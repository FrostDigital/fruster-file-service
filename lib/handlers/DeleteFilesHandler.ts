import S3Client from "../clients/S3Client";
import * as log from "@fruster/log";
import { FrusterRequest, FrusterResponse, errors } from "@fruster/bus";
import { injectable, subscribe } from "@fruster/decorators";
import { getFileName } from "../util/utils";
import DeleteFilesRequest from "../../schemas/DeleteFilesRequest";
import docs from "../docs";
import constants from "../constants";

@injectable()
class DeleteFilesHandler {

	s3 = new S3Client();

	/**
	 * Handle http request.
	 *
	 * @param {FrusterRequest} req
	 */
	@subscribe({
		subject: constants.endpoints.service.DELETE_FILE,
		docs: docs.service.DELETE_FILE
	})
	async handle({ data: { urls, url, files, file } }: FrusterRequest<DeleteFilesRequest>): Promise<FrusterResponse<void>> {
		try {
			if (urls) {
				const objects = urls.map(url => ({ Key: getFileName(url) }));

				await this.s3.deleteObjects(objects);
			} else if (url) {
				const key = getFileName(url);

				await this.s3.deleteObject(key);
			} else if (files) {
				await this.s3.deleteObjects(files.map(({ key, version }) => ({ Key: key, VersionId: version })));
			} else if (file) {
				await this.s3.deleteObject(file.key, file.version);
			}
		} catch (err) {
			log.error(err);
			throw errors.internalServerError(err);
		}

		return { status: 200, data: undefined };
	}
}

export default DeleteFilesHandler;
