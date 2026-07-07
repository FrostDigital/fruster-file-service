type UpdateImageResponse = {
	/** The url to the file. If `config.PROXY_IMAGES` is 'true' this is the proxied url, otherwise it is the direct address to amazon s3. */
	url?: string;
	/** Only exists if `config.PROXY_IMAGES` is 'true'; if this is the case, this is the direct address to amazon s3. */
	amazonUrl?: string;
	/** File name after upload. */
	key?: string;
};

export default UpdateImageResponse;
