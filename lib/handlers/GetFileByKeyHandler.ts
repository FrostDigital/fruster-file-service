import { Request, Response } from "express";

import S3Client from "../clients/S3Client";
import * as log from "@fruster/log";

class GetFileByKeyHandler {

	s3 = new S3Client();

	/**
	 * Handle http request.
	 */
	async handleHttp({ params }: Request<{ fileKey: string, rest?: string[] }>, res: Response) {
		const fileKey = [params.fileKey, ...(params.rest || [])].join("/");

		log.debug(`GET file ${fileKey}`);

		const { data, mimetype } = await this.s3.getObject(fileKey);

		return this.sendResponse(res, data, mimetype);
	}

	private sendResponse(res: Response, data: Buffer, mimetype?: string) {
		res.type(mimetype || "application/octet-stream");
		return res.send(data);
	}
}

export default GetFileByKeyHandler;
