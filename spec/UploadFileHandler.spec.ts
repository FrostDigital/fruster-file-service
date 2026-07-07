import bus from "@fruster/bus";
import testUtils from "@fruster/test-utils";
import conf from "../conf";
import { start } from "../file-service";
import constants from "../lib/constants";

import * as specUtils from "./support/spec-utils";

describe("UploadFileHandler", () => {
	if (!process.env.CI) {
		console.log("Enable test by setting env var CI to any value");
		return;
	}

	const httpPort = Math.floor(Math.random() * 6000 + 2000);
	const baseUri = `http://127.0.0.1:${httpPort}`;

	/** @type {number} */
	let originalTimeout = 0;

	beforeEach(() => {
		originalTimeout = jasmine.DEFAULT_TIMEOUT_INTERVAL;
		jasmine.DEFAULT_TIMEOUT_INTERVAL = 10000;
	});

	afterEach(() => {
		conf.proxyImages = false;
		jasmine.DEFAULT_TIMEOUT_INTERVAL = originalTimeout;
	});

	testUtils.startBeforeAll({
		mockNats: true,
		service: (connection: any) => {
			start(connection.natsUrl, httpPort);
		},
		bus
	});

	it("should upload file to s3 bucket", async () => {
		const { statusCode, body: { data } } = await specUtils.post(baseUri, constants.endpoints.http.UPLOAD_FILE, "data/trump.jpg");

		expect(statusCode).toBe(201, "statusCode");
		expect(data.url).toContain("fruster-uploads", "data.url");
		expect(data.originalName).toBe("trump.jpg", "data.originalName");
		expect(data.key).toContain(".jpg", "data.key");
	});

	it("should upload file to s3 bucket with path", async () => {
		const { statusCode, body: { data } } = await specUtils.post(baseUri, constants.endpoints.http.UPLOAD_FILE + "?path=/foo/bar", "data/trump.jpg");

		expect(statusCode).toBe(201, "statusCode");
		expect(data.url).toContain("fruster-uploads", "data.url");
		expect(data.originalName).toBe("trump.jpg", "data.originalName");
		expect(data.key).toContain(".jpg", "data.key");
	});


	it("should upload file to s3 bucket and proxy url if proxyImages config is set to true", async () => {
		conf.proxyImages = true;

		const { statusCode, body: { data } } = await specUtils.post(baseUri, constants.endpoints.http.UPLOAD_FILE, "data/trump.jpg");

		expect(statusCode).toBe(201, "statusCode");
		expect(data.url).toContain(conf.proxyImageUrl, "data.url");
		expect(data.originalName).toBe("trump.jpg", "data.originalName");
		expect(data.key).toContain(".jpg", "data.key");
	});

	it("should upload file to s3 bucket and keep file extension from uploaded file", async () => {
		const { statusCode, body: { data } } = await specUtils.post(baseUri, constants.endpoints.http.UPLOAD_FILE, "data/random-file-format.fit");

		expect(statusCode).toBe(201, "statusCode");
		expect(data.url).toContain("fruster-uploads", "data.url");
		expect(data.originalName).toBe("random-file-format.fit", "data.originalName");
		expect(data.key).toContain(".fit", "data.key");
	});

	it("should upload file to s3 bucket and set file extension from mimetype if no extension is set in file name", async () => {
		const { statusCode, body: { data } } = await specUtils.post(baseUri, constants.endpoints.http.UPLOAD_FILE, "data/file-without-extension");

		expect(statusCode).toBe(201, "statusCode");
		expect(data.url).toContain("fruster-uploads", "data.url");
		expect(data.originalName).toBe("file-without-extension", "data.originalName");
		expect(data.key).toContain(".bin", "data.key");
	});

	it("should fail if no file was provided", async () => {
		const { statusCode, body: { status, error } } = await specUtils.post(baseUri, constants.endpoints.http.UPLOAD_FILE, null);

		expect(statusCode).toBe(400, "statusCode");
		expect(status).toBe(400, "status");
		expect(error.title).toBe("No file provided", "error.title");
	});

});

/** Since this is the only test that should have a small file size limit this has to be in its own describe */
xdescribe("UploadFileHandler pt. 2", () => {
	const httpPort = Math.floor(Math.random() * 6000 + 2000);
	const baseUri = `http://127.0.0.1:${httpPort}`;

	// const fs = require("fs");
	// const path = require("path");
	// const directory = "./images";

	beforeEach(() => {
		conf.maxFileSize = 0.0001;
	});

	afterEach(() => {
		conf.maxFileSize = 5;
		conf.proxyImages = false;
	});

	testUtils.startBeforeAll({
		mockNats: true,
		service: (connection: any) => start(connection.natsUrl, httpPort),
		bus: bus
	});

	it("should fail to upload a large file", async () => {
		const { statusCode, body: { status, error } } = await specUtils.post(baseUri, constants.endpoints.http.UPLOAD_FILE, "data/large-image.jpg");

		expect(statusCode).toBe(400, "statusCode");
		expect(status).toBe(400, "status");
		expect(error.title).toBe("File too large", "error.title");
		expect(error.detail).toBeDefined("error.detail");
	});

});
