import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

/**
 * Filesystem-backed fake for @aws-sdk/client-s3's S3Client, used in tests only.
 *
 * Mirrors the subset of commands used by S3Client.ts, storing objects as real files
 * under `<Bucket>/<Key>` so tests can upload a file and later fetch/check/delete it,
 * matching the round-trip behavior the test suite relies on.
 */
export class FakeS3Client {

	async send(command: any): Promise<any> {
		const name = command.constructor.name;
		const input = command.input;

		switch (name) {
			case "PutObjectCommand":
				return this.putObject(input);
			case "GetObjectCommand":
				return this.getObject(input);
			case "HeadObjectCommand":
				return this.headObject(input);
			case "DeleteObjectCommand":
				return this.deleteObject(input);
			case "DeleteObjectsCommand":
				return this.deleteObjects(input);
			case "ListObjectsCommand":
				return this.listObjects(input);
			case "DeleteBucketCommand":
				return this.deleteBucket(input);
			default:
				throw new Error(`FakeS3Client: unsupported command ${name}`);
		}
	}

	private objectPath(bucket: string, key: string) {
		return path.join(bucket, key);
	}

	private async putObject({ Bucket, Key, Body }: any) {
		const dest = this.objectPath(Bucket, Key);

		fs.mkdirSync(path.dirname(dest), { recursive: true });

		const buffer: Buffer = Buffer.isBuffer(Body)
			? Body
			: typeof Body === "string"
				? Buffer.from(Body)
				: await streamToBuffer(Body);

		fs.writeFileSync(dest, buffer);

		return { ETag: `"${md5(buffer)}"` };
	}

	private async getObject({ Bucket, Key }: any) {
		const filePath = this.objectPath(Bucket, Key);

		if (!fs.existsSync(filePath)) {
			const err: any = new Error("The specified key does not exist.");
			err.name = "NoSuchKey";
			err.Code = "NoSuchKey";
			err.$metadata = { httpStatusCode: 404 };
			throw err;
		}

		const data = fs.readFileSync(filePath);

		return {
			Body: toWebStreamLike(data),
			ContentLength: data.length,
			ETag: `"${md5(data)}"`,
			LastModified: fs.statSync(filePath).mtime
		};
	}

	private async headObject({ Bucket, Key }: any) {
		const filePath = this.objectPath(Bucket, Key);

		if (!fs.existsSync(filePath)) {
			const err: any = new Error("Not Found");
			err.name = "NotFound";
			err.$metadata = { httpStatusCode: 404 };
			throw err;
		}

		const data = fs.readFileSync(filePath);

		return {
			ContentLength: data.length,
			ETag: `"${md5(data)}"`,
			LastModified: fs.statSync(filePath).mtime
		};
	}

	private async deleteObject({ Bucket, Key }: any) {
		const filePath = this.objectPath(Bucket, Key);

		if (fs.existsSync(filePath))
			fs.unlinkSync(filePath);

		return {};
	}

	private async deleteObjects({ Bucket, Delete }: any) {
		const deleted: any[] = [];
		const errors: any[] = [];

		for (const { Key } of Delete?.Objects || []) {
			const filePath = this.objectPath(Bucket, Key);

			if (fs.existsSync(filePath)) {
				fs.unlinkSync(filePath);
				deleted.push({ Key });
			} else {
				errors.push({ Key, Code: "NoSuchKey" });
			}
		}

		return { Deleted: deleted, Errors: errors };
	}

	private async listObjects({ Bucket, MaxKeys, Prefix }: any) {
		if (!fs.existsSync(Bucket))
			return { Contents: [] };

		const files = walk(Bucket).filter(file => {
			const key = path.relative(Bucket, file);
			return !Prefix || key.startsWith(Prefix);
		});

		const limited = files.slice(0, MaxKeys || 1000);

		return {
			Contents: limited.map(file => {
				const stat = fs.statSync(file);

				return {
					Key: path.relative(Bucket, file),
					ETag: `"${md5(fs.readFileSync(file))}"`,
					LastModified: stat.mtime,
					Size: stat.size
				};
			}),
			IsTruncated: files.length > limited.length
		};
	}

	private async deleteBucket({ Bucket }: any) {
		if (fs.existsSync(Bucket))
			fs.rmSync(Bucket, { recursive: true, force: true });

		return {};
	}

	/**
	 * Fakes a presigned url. Mirrors mock-aws-s3's behavior of throwing
	 * if the file does not exist, since callers rely on that.
	 */
	async getSignedUrl(bucket: string, key: string) {
		const filePath = this.objectPath(bucket, key);

		if (!fs.existsSync(filePath)) {
			const err: any = new Error("Not Found");
			err.name = "NotFound";
			err.$metadata = { httpStatusCode: 404 };
			throw err;
		}

		return `https://s3.eu-west-1.amazonaws.com/${bucket}/${key}` +
			"?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20260101T000000Z" +
			"&X-Amz-Expires=3600&X-Amz-SignedHeaders=host" +
			"&X-Amz-Signature=0000000000000000000000000000000000000000000000000000000000000000";
	}
}

function walk(dir: string): string[] {
	const results: string[] = [];

	for (const entry of fs.readdirSync(dir)) {
		const entryPath = path.join(dir, entry);
		const stat = fs.statSync(entryPath);

		if (stat.isDirectory())
			results.push(...walk(entryPath));
		else
			results.push(entryPath);
	}

	return results;
}

function md5(data: Buffer) {
	return crypto.createHash("md5").update(data).digest("hex");
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
	const chunks: Buffer[] = [];

	for await (const chunk of stream)
		chunks.push(Buffer.from(chunk));

	return Buffer.concat(chunks);
}

/**
 * Mimics the minimal subset of the SdkStream/web-stream-like interface that
 * @aws-sdk/client-s3's GetObjectCommand response Body normally exposes,
 * since S3Client.ts only needs the raw bytes.
 */
function toWebStreamLike(data: Buffer) {
	return {
		transformToByteArray: async () => new Uint8Array(data),
		transformToString: async (encoding?: string) => data.toString((encoding as BufferEncoding) || "utf-8"),
	};
}
