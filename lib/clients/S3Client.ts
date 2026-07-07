import {
	S3Client as AwsS3Client,
	PutObjectCommand,
	GetObjectCommand,
	HeadObjectCommand,
	DeleteObjectCommand,
	DeleteObjectsCommand,
	ListObjectsCommand,
	DeleteBucketCommand,
	ObjectIdentifier
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import * as log from "@fruster/log";
import { errors } from "@fruster/bus";
import conf from "../../conf";
import { ListObjectResponse } from "../models/ListObjectsResponse";
import { FakeS3Client } from "./FakeS3Client";

const { s3Bucket, awsAccessKeyId, awsSecretAccessKey } = conf;

const useMockS3 = !!(process.env.CI || conf.mockS3);

if (process.env.CI) {
	log.warn("Running in mocked mode as CI is set, this should only be set when running tests")
}

function createClient(): AwsS3Client | FakeS3Client {
	if (useMockS3) {
		return new FakeS3Client();
	}

	return new AwsS3Client({
		credentials: awsAccessKeyId && awsSecretAccessKey ? {
			accessKeyId: awsAccessKeyId,
			secretAccessKey: awsSecretAccessKey
		} : undefined,
		endpoint: conf.s3Endpoint,
		region: conf.s3Region || "eu-west-1",
		forcePathStyle: conf.s3ForcePathStyle || undefined
	});
}

class S3Client {

	private mocked = useMockS3;

	s3 = createClient();

	/**
	 * Check file is exist
	 *
	 * @param {String} fileName
	 *
	 * @returns {Promise}
	 */
	async checkIfExists(fileName: string) {
		try {
			await this.s3.send(new HeadObjectCommand({ Bucket: s3Bucket, Key: fileName }));
			log.debug(fileName, "does exist");
			return true;
		} catch (err) {
			log.debug(fileName, "does not exist");
			return false;
		}
	}

	/**
	 * Upload file to s3 bucket
	 *
	 * @param {String} fileName
	 * @param {String} mime
	 * @param {Buffer} data
	 *
	 * @returns {Promise<Object>}
	 */
	async uploadFile(fileName: string, data: Buffer, mime?: string): Promise<{ Location: string, Key: string }> {
		if (this.mocked) {
			await this.s3.send(new PutObjectCommand({
				Bucket: s3Bucket,
				Key: fileName,
				ContentType: mime,
				Body: data,
				ACL: conf.s3Acl as any
			}));

			return { Location: `${s3Bucket}/${fileName}`, Key: fileName };
		}

		const upload = new Upload({
			client: this.s3 as AwsS3Client,
			params: {
				Bucket: s3Bucket,
				Key: fileName,
				ContentType: mime,
				Body: data,
				ACL: conf.s3Acl as any
			}
		});

		const result = await upload.done();

		return { Location: result.Location || "", Key: fileName };
	}

	/**
	 * @param {String} key
	 * @param {Number} expires
	 *
	 * @returns {Promise}
	 */
	async getSignedUrl(key: string, expires = 60 * 1000): Promise<string> {
		if (this.mocked)
			return (this.s3 as FakeS3Client).getSignedUrl(s3Bucket, key);

		const command = new GetObjectCommand({ Bucket: s3Bucket, Key: key });

		return getSignedUrl(this.s3 as AwsS3Client, command, { expiresIn: Math.floor(expires / 1000) });
	}

	/**
	 * Delete file from s3 bucket
	 *
	 * @param {String} file
	 *
	 * @returns {Promise}
	 */
	async deleteObject(file: string, version?: string) {
		return this.s3.send(new DeleteObjectCommand({ Bucket: s3Bucket, Key: file, VersionId: version }));
	}

	/**
	 * Delete files from s3 bucket
	 *
	 * @param {Array<Object>} files
	 *
	 * @returns {Promise}
	 */
	async deleteObjects(files: ObjectIdentifier[]) {
		return this.s3.send(new DeleteObjectsCommand({
			Bucket: s3Bucket,
			Delete: {
				Objects: files,
				Quiet: false
			}
		}));
	}

	async getObject(key: string) {
		try {
			const file = await this.s3.send(new GetObjectCommand({ Bucket: s3Bucket, Key: key }));

			if (!file.Body) {
				throw new Error("Missing file body");
			}

			const data = Buffer.from(await file.Body.transformToByteArray());

			return {
				data,
				mimetype: file.ContentType
			}
		} catch (err) {
			log.error("Failed to get object", err);
			throw errors.notFound(`File ${key} does not exist`);
		}
	}

	async getObjects(): Promise<ListObjectResponse> {
		try {
			const { Contents } = await this.s3.send(new ListObjectsCommand({ Bucket: s3Bucket, MaxKeys: 2000 }));

			const files: { key: string }[] = [];

			Contents?.forEach(({ Key }: any) => {
				if (Key)
					files.push({ key: Key });
			});

			return { files };
		} catch (err) {
			log.error("Failed to get object", err);
			throw errors.internalServerError(err);
		}
	}

	/**
	 * This use only for unit tests
	 */
	async deleteBucket() {
		try {
			await this.s3.send(new DeleteBucketCommand({ Bucket: s3Bucket }));
		} catch (err) {
			throw errors.internalServerError(err);
		}
	}
}

export default S3Client;
