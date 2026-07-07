
import * as log from "@fruster/log";
import { FrusterRequest, FrusterResponse, errors } from "@fruster/bus";
import { injectable, subscribe } from "@fruster/decorators";

import S3Client from "../clients/S3Client";
import { ListObjectResponse } from "../models/ListObjectsResponse";
import docs from "../docs";
import constants from "../constants";

@injectable()
class GetFilesHandler {

	s3 = new S3Client();

	/**
	 * Handle service request.
	 *
	 * @param {FrusterRequest} req
	 */
	@subscribe({
		subject: constants.endpoints.service.GET_FILES,
		docs: docs.service.GET_FILES
	})
	async handle({ }: FrusterRequest<void>): Promise<FrusterResponse<ListObjectResponse>> {
		let data: ListObjectResponse;

		try {
			data = await this.s3.getObjects();
		} catch (err) {
			log.error(err);
			throw errors.internalServerError();
		}

		return { status: 200, data };
	}
}

export default GetFilesHandler;
