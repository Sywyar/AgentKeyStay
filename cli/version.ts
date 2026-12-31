declare const VERSION: string;

/** Of the npm package. The build puts it in. */
export const version = typeof VERSION === "undefined" ? "0.0.0" : VERSION;
