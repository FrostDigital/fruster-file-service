type ObjectIdentifier = {
	/** Key name of the object. */
	key: string;
	/** Used to reference a specific version of the object */
	version?: string;
};

type DeleteFilesRequest = {
	/** The url to the file. */
	url?: string;
	/** The urls to the file. */
	urls?: string[];
	file?: ObjectIdentifier;
	/** File keys and versions of the files */
	files?: ObjectIdentifier[];
};

export default DeleteFilesRequest;
