import { FrusterRequest, FrusterResponse } from "@fruster/bus";
import { injectable, subscribe } from "@fruster/decorators";
import conf from "../../conf";
import S3Client from "../clients/S3Client";
import GetSignedUrlResponse from "../../schemas/GetSignedUrlResponse";

export const SUBJECT = `${conf.serviceName}.get-signed-url`;

type GetSignedUrlRequest = {
	file: string;
	expires: number;
};

@injectable()
class GetSignedUrlHandler {

	s3 = new S3Client();

	@subscribe({
		subject: SUBJECT,
		docs: {
			description: "Gets an temporary url to a file that will expire after provided or default TTL",
			errors: {
				INTERNAL_SERVER_ERROR: "Something unexpected happened.",
				BAD_REQUEST: "Request has invalid or missing fields."
			}
		}
	})
	async handle({ data: { file, expires } }: FrusterRequest<GetSignedUrlRequest>): Promise<FrusterResponse<GetSignedUrlResponse>> {
		return {
			status: 200,
			data: {
				url: await this.s3.getSignedUrl(this.sanitizeFilePath(file), expires)
			}
		};
	}

	private sanitizeFilePath(filePath: string) {
		filePath = filePath.trim();

		if (filePath.includes("http://") || filePath.includes("https://")) {
			filePath = filePath.replace("http://", "").replace("https://", "");
			return filePath.substr(filePath.indexOf("/") + 1);
		}

		if (filePath.indexOf("/") === 0)
			return filePath.substr(1);

		return filePath;
	}

}

export default GetSignedUrlHandler;
