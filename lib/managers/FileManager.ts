import * as log from "@fruster/log";
import * as fs from "fs";
import sharp from "sharp";
import mime from "mime-types";
import { v4 } from "uuid";
import conf from "../../conf";
import S3Client from "../clients/S3Client";
import constants from "../constants";
import ImageQuery from "../models/ImageQuery";
import { buildImageUrl, downloadTempFile, formatS3Path, getImageFileNameFromQuery, isImage, readFile, removeFile } from "../util/utils";
import path from "path";
import { exec } from "child_process";
import InMemoryVideoCacheRepo from "../repos/InMemoryVideoCacheRepo";
import bus, { errors } from "@fruster/bus";
import { UploadedFile } from "express-fileupload";


const { temporaryImageLocation, endpoints } = constants;

class FileManager {

	s3 = new S3Client();

	constructor(private inMemoryVideoCacheRepo: InMemoryVideoCacheRepo) { }

	/**
	 * Process image - resize, rotate
	 *
	 * @param {String} imageName
	 * @param {Object} query
	 *
	 * @returns {Promise<Object>}
	 */
	async processImage(imageName: string, query: ImageQuery) {
		const operationId = `{{${v4()}}}`;

		const tempFileLocation = `${temporaryImageLocation}/${imageName}${operationId}`;

		/**
		 * Download the file and use it to overwrite
		 */
		await downloadTempFile(this.s3, imageName, tempFileLocation);

		log.debug(`Image was downloaded to - ${tempFileLocation}`);

		const tmpImage = await readFile(tempFileLocation);

		let format: string | undefined;

		try {
			({ format } = await sharp(tmpImage).metadata());
		} catch (err) {
			// Buffer isn't a decodable image
		}

		/**
		 * If buffer is something else than an image or has no file type (image not found)
		 */
		if (!isImage(format)) {
			// await removeFile(tempFileLocation);
			log.warn("Invalid/unknown mime type for image", format);
			throw errors.badRequest("Invalid/unknown mime type for image");
		}

		const mimeType = mime.lookup(format!) || undefined;

		//file name for new file
		const fileNameWithQuery = getImageFileNameFromQuery(imageName, query);
		const newFileLocation = `${temporaryImageLocation}/${fileNameWithQuery}${operationId}`;
		//write stream for new file
		const file = await fs.createWriteStream(newFileLocation);

		let updatedFile = sharp(tmpImage);

		// rotate
		if (query.angle) {
			// Keep any existing metadata before rotating
			updatedFile = updatedFile.withMetadata().rotate(query.angle);
		}

		// resize
		if (query.height || query.width) {
			if (!query.angle) {
				// Rotate without any param to instruct sharp to merge any exif orientation before resizing
				// but only if angle is not already set
				updatedFile = updatedFile.rotate()
			}

			updatedFile = updatedFile.resize(query.width || null, query.height || null);
		}

		// set image quality - default quality is setting, if not set proxyImagesQuality
		if (conf.proxyImagesQuality && conf.proxyImagesQuality <= 100 && conf.proxyImagesQuality > 0) {
			// @ts-ignore
			updatedFile.toFormat(format, { quality: conf.proxyImagesQuality });
		}

		updatedFile.pipe(file);

		// use this buffer rather than reading updated file again
		const updatedImageBuffer = await updatedFile.toBuffer();

		await updatedFile.end();

		// upload updated file to s3
		const { Location, Key } = await this.s3.uploadFile(fileNameWithQuery, updatedImageBuffer, mimeType);

		log.debug(`File uploaded to ${Location}`);

		// remove the old file and updated file from local
		await removeFile(tempFileLocation);
		await removeFile(newFileLocation);

		const respBody: {
			amazonUrl: string,
			updatedImageBuffer: Buffer,
			key: string,
			url?: string,
			mime?: string
		} = {
			amazonUrl: Location,
			key: Key,
			updatedImageBuffer,
			mime: mimeType
		};

		if (conf.proxyImages)
			respBody.url = buildImageUrl(conf.proxyImageUrl, Key);

		return respBody;
	}

	/**
	 * Encodes/transcode the video and uploads to s3.
	 *
	 * The process might take some time, once finished a messages will be published
	 * on the bus so any other service can react on that.
	 */
	processVideo(reqId: string, file: UploadedFile, pathPrefix = "") {
		const parsedFile = path.parse(file.name);
		const ext = conf.videoFormat ? `.${conf.videoFormat}` : parsedFile.ext;
		const hash = v4().substring(0, 7);
		const outputFileName = `tra_${file.name.replace(parsedFile.ext, "").replace(/\./g, "_")}${hash}${ext}`;

		const outputFile = `${constants.temporaryVideoLocation}/${outputFileName}`;

		const s3Key = formatS3Path(pathPrefix) + outputFileName;

		const url = `${conf.videoBaseUri}/${s3Key}`;

		exec(`ffmpeg -y -i ${file.tempFilePath} -vf scale="w='if(gt(a,1),-2,min(${conf.videoQuality},iw))':h='if(gt(a,1),min(${conf.videoQuality},ih),-2)" -vcodec libx264 -profile:v baseline -level 3.0 -pix_fmt yuv420p -preset veryfast -tune fastdecode -crf 25 -c:a aac -b:a 128k -ac 2 ${outputFile}`, async (error, stdout, stderr) => {
			if (error)
				throw errors.internalServerError(error);

			// No error handle for stderr. Because ffmpeg outputs all of its logging data to stderr.

			log.debug(`Video transcode is finished for ${outputFileName}`);

			const data = fs.readFileSync(outputFile);

			const mimeType = mime.lookup(outputFileName) || undefined;

			if (!mimeType) {
				log.warn("Invalid/unknown file type", file.name);
			}

			await this.s3.uploadFile(s3Key, Buffer.from(data), mimeType);

			log.debug(`${s3Key} is uploaded to s3`);

			if (!this.inMemoryVideoCacheRepo.add(file.name))
				fs.unlinkSync(file.tempFilePath);

			fs.unlinkSync(outputFile);

			log.debug(`${file.tempFilePath} and ${outputFile} is deleted from file service`);

			bus.publish({
				subject: `${conf.serviceName}.process-completed`,
				message: {
					reqId,
					data: {
						url
					}
				}
			});
		});

		return {
			location: url,
			key: outputFileName,
		};
	}

	/**
	 * Create thumbnails for the video
	 */
	async createThumbnails(file: UploadedFile, generatedVideoFileName: string, pathPrefix = ""): Promise<string[]> {
		const thumbnails: string[] = [];

		const folder = `${constants.temporaryImageLocation}/${generatedVideoFileName}`;
		const ext = "png";
		const mime = "image/png";

		fs.mkdirSync(folder, { recursive: true });

		try {
			const durationSec = await getVideoDurationSec(file.tempFilePath);
			const timestamps = evenlySpacedTimestamps(durationSec, conf.noOfThumbnails);

			for (let i = 0; i < timestamps.length; i++) {
				const filename = `${generatedVideoFileName}-${timestamps[i]}.${ext}`;
				const outputPath = `${folder}/${filename}`;

				await extractFrameAt(file.tempFilePath, timestamps[i], outputPath);

				const data = fs.readFileSync(outputPath);
				const s3Key = formatS3Path(pathPrefix) + filename;

				const { Location, Key } = await this.s3.uploadFile(s3Key, Buffer.from(data), mime);

				if (conf.proxyImages)
					thumbnails.push(buildImageUrl(conf.proxyImageUrl, Key));
				else
					thumbnails.push(Location);

				fs.unlinkSync(outputPath);
			}

			log.debug(`${thumbnails.length} thumbnail(s) has been created.`);
		} catch (err) {
			log.error("Could not created thumbnails", err);
			throw err;
		} finally {
			fs.rmdirSync(folder);
		}

		if (!this.inMemoryVideoCacheRepo.add(generatedVideoFileName))
			fs.unlinkSync(file.tempFilePath);

		return thumbnails;
	}
}

/**
 * Reads the video's duration (in seconds) via ffprobe.
 */
function getVideoDurationSec(inputFile: string): Promise<number> {
	return new Promise((resolve, reject) => {
		exec(
			`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 ${inputFile}`,
			(error, stdout) => {
				if (error)
					return reject(error);

				resolve(Number.parseFloat(stdout.trim()));
			}
		);
	});
}

/**
 * Mirrors fluent-ffmpeg's default .screenshots() behavior of picking `count`
 * timestamps evenly spaced across the video's duration.
 */
function evenlySpacedTimestamps(durationSec: number, count: number): number[] {
	if (count <= 0)
		return [];

	const step = durationSec / (count + 1);

	return Array.from({ length: count }, (_, i) => Math.round((i + 1) * step));
}

/**
 * Extracts a single frame at the given timestamp (in seconds) to outputPath.
 */
function extractFrameAt(inputFile: string, timestampSec: number, outputPath: string): Promise<void> {
	return new Promise((resolve, reject) => {
		exec(
			`ffmpeg -y -ss ${timestampSec} -i ${inputFile} -frames:v 1 ${outputPath}`,
			(error) => {
				if (error)
					return reject(error);

				resolve();
			}
		);
	});
}

export default FileManager;
