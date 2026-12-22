const ua = navigator.userAgent;

/** iPhone or iPad, any browser. iPads report themselves as Macs, but no Mac has a touch screen. */
export const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

export const isMobile = isIOS || (navigator.userAgentData?.mobile ?? /Mobi|Android/i.test(ua));

const isSafari = /^((?!chrom|android|edg|fxios|opr).)*safari/i.test(ua);

/**
 * Safari can lose a finished photo before its download prompt is answered ("WebKitBlobResource error 1"),
 * so there the app keeps the bytes itself and saves when the user taps.
 */
export const savesOnTap = isIOS || isSafari;
