import fs from "fs";
import * as log from "@fruster/log";

function headersToObject(headers: Headers): Record<string, string> {
	const result: Record<string, string> = {};
	headers.forEach((value, key) => (result[key] = value));
	return result;
}

async function parseBody(res: Response): Promise<any> {
	const text = Buffer.from(await res.arrayBuffer()).toString("utf-8");

	if (text.length === 0)
		return {};

	try {
		return JSON.parse(text);
	} catch (err) {
		return text;
	}
}

export async function post(baseUri: string, path: string, imageNames?: string | string[] | null): Promise<any> {
	const formData = new FormData();

	if (imageNames) {
		const files = Array.isArray(imageNames) ? imageNames : [imageNames];
		const fieldName = Array.isArray(imageNames) ? "files" : "file";

		for (const imageName of files) {
			const filePath = __dirname + "/" + imageName;
			const buffer = fs.readFileSync(filePath);
			const blob = new Blob([buffer]);

			formData.append(fieldName, blob, imageName.split("/").pop());
		}
	}

	const res = await fetch(baseUri + path, { method: "POST", body: formData });

	return {
		statusCode: res.status,
		status: res.status,
		headers: headersToObject(res.headers),
		body: await parseBody(res)
	};
}

export async function get(baseUri: string, path?: string): Promise<any> {
	const url = path ? baseUri + path : baseUri;

	const res = await fetch(url);

	return {
		statusCode: res.status,
		status: res.status,
		headers: headersToObject(res.headers),
		body: await parseBody(res)
	};
}

export function removeFilesInDirectory(dirPath: string): void {
	let files: string[];

	try {
		files = fs.readdirSync(dirPath);
	} catch (e) {
		return;
	}

	if (files.length > 0) {
		for (let i = 0; i < files.length; i++) {
			const filePath = dirPath + "/" + files[i];

			if (fs.statSync(filePath).isFile()) {
				try {
					fs.unlinkSync(filePath);
				} catch (err) {
					log.error(err);
				}
			} else {
				removeFilesInDirectory(filePath);
			}
		}
	}
}
