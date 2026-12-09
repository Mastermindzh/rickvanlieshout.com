interface SrcSetCandidate {
  url: string;
  width: number;
}

// Must match the medium-zoom `margin` option (gatsby-remark-images-medium-zoom default)
const ZOOM_MARGIN = 24;

export const parseSrcSet = (srcSet: string): SrcSetCandidate[] =>
  srcSet
    .split(/,\s+/)
    .map((entry) => {
      const [url, descriptor = ""] = entry.trim().split(/\s+/);
      const width = /^\d+w$/.test(descriptor) ? Number.parseInt(descriptor, 10) : 0;
      return { url, width };
    })
    .filter(({ url, width }) => url && width > 0)
    .sort((a, b) => a.width - b.width);

export const pickSrcSetCandidate = (srcSet: string, requiredWidth: number): string | undefined => {
  const candidates = parseSrcSet(srcSet);
  return (candidates.find(({ width }) => width >= requiredWidth) ?? candidates.at(-1))?.url;
};

const getSrcSets = (image: HTMLImageElement): string[] => {
  const picture = image.parentElement?.tagName === "PICTURE" ? image.parentElement : null;
  const sourceSrcSets = picture
    ? Array.from(picture.querySelectorAll("source"), (source) => source.srcset)
    : [];
  return [...sourceSrcSets, image.srcset].filter(Boolean);
};

/**
 * Returns the smallest srcset image that can fill the viewport when zoomed,
 * using the same format (e.g. webp) the browser selected for the inline image.
 */
const getZoomSrc = (image: HTMLImageElement): string | undefined => {
  const srcSets = getSrcSets(image);
  if (srcSets.length === 0) {
    return undefined;
  }

  const currentPath = image.currentSrc
    ? new URL(image.currentSrc, window.location.href).pathname
    : "";
  const srcSet = srcSets.find((set) => currentPath && set.includes(currentPath)) ?? srcSets[0];

  const { width, height } = image.getBoundingClientRect();
  const aspectRatio = width > 0 && height > 0 ? width / height : 1;
  const viewportWidth = document.documentElement.clientWidth - ZOOM_MARGIN * 2;
  const viewportHeight = window.innerHeight - ZOOM_MARGIN * 2;
  const displayWidth = Math.min(viewportWidth, viewportHeight * aspectRatio);

  return pickSrcSetCandidate(srcSet, Math.ceil(displayWidth * (window.devicePixelRatio || 1)));
};

export default getZoomSrc;
