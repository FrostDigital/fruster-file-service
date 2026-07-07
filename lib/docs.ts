import conf from "../conf";

const internalServerError = "Something unexpected happened.";
const badRequest = "Request has invalid or missing fields.";

const docs = {

	http: {

		UPDATE_IMAGE: {
			description: "Updates image width, height and/or rotation. Will process images and save in S3.",
			errors: {
				INTERNAL_SERVER_ERROR: internalServerError,
				BAD_REQUEST: badRequest
			}
		},

		GET_FILE: {
			description: "Get file by file key (name)",
			params: {
				fileKey: "The file key that need to get"
			},
			errors: {
				INTERNAL_SERVER_ERROR: internalServerError,
				NOT_FOUND: "File does not exist"
			}
		}

	},

	service: {

		DELETE_FILE: {
			description: "Delete file from s3 bucket",
			errors: {
				INTERNAL_SERVER_ERROR: internalServerError,
				BAD_REQUEST: badRequest
			}
		},

		GET_FILES: {
			description: "Get all files in the bucket",
			errors: {
				INTERNAL_SERVER_ERROR: internalServerError
			}
		}

	}

};


export default docs;
