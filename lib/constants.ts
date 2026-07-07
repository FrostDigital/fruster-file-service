import conf from "../conf";
import os from "os";
import path from "path";

export default {

	serviceName: conf.serviceName,

	temporaryImageLocation: path.join(os.tmpdir(), "images"),

	temporaryVideoLocation: path.join(os.tmpdir(), "videos"),

	temporaryUploadLocation: path.join(os.tmpdir(), "uploads"),

	endpoints: {

		http: {

			UPLOAD_FILE: "/upload",

			HEALTH: "/health",

			GET_IMAGE: "/image/:imageName{/*rest}",

			GET_FILE: "/file/:fileKey{/*rest}",

			bus: {

				UPDATE_IMAGE: `http.put.${conf.httpBasePath.replace(/\//g, ".").toLowerCase()}.image.:imageName`

			}

		},

		service: {

			GET_SIGNED_URL: `${conf.serviceName}.get-signed-url`,
			GET_IMAGE_PROXY_CACHE: `${conf.serviceName}.get-image-proxy-cache`,
			DELETE_FILE: `${conf.serviceName}.delete-file`,
			GET_FILES: `${conf.serviceName}.get-files`,

		}

	}

};
