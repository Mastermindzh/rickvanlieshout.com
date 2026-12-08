import getZoomSrc, { parseSrcSet, pickSrcSetCandidate } from "./get-zoom-src";

const webpSrcSet = `/static/a/240.webp 240w,
/static/a/960.webp 960w,
/static/a/1920.webp 1920w,
/static/a/4080.webp 4080w`;

const jpgSrcSet = "/static/a/240.jpg 240w, /static/a/960.jpg 960w, /static/a/1920.jpg 1920w";

test("parseSrcSet", () => {
  expect(parseSrcSet("")).toEqual([]);
  expect(parseSrcSet("/b.jpg 960w, /a.jpg 240w, /c.jpg 2x")).toEqual([
    { url: "/a.jpg", width: 240 },
    { url: "/b.jpg", width: 960 },
  ]);
});

test("pickSrcSetCandidate", () => {
  expect(pickSrcSetCandidate(webpSrcSet, 900)).toBe("/static/a/960.webp");
  expect(pickSrcSetCandidate(webpSrcSet, 960)).toBe("/static/a/960.webp");
  expect(pickSrcSetCandidate(webpSrcSet, 2000)).toBe("/static/a/4080.webp");
  expect(pickSrcSetCandidate(webpSrcSet, 9000)).toBe("/static/a/4080.webp");
  expect(pickSrcSetCandidate("", 900)).toBeUndefined();
});

describe("getZoomSrc", () => {
  const createImage = (currentSrc: string) => {
    document.body.innerHTML = `<picture>
      <source srcset="${webpSrcSet}" type="image/webp">
      <source srcset="${jpgSrcSet}" type="image/jpeg">
      <img src="/static/a/960.jpg">
    </picture>`;
    const image = document.querySelector("img") as HTMLImageElement;
    Object.defineProperty(image, "currentSrc", { value: currentSrc });
    image.getBoundingClientRect = () => ({ width: 800, height: 400 }) as DOMRect;
    return image;
  };

  beforeEach(() => {
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      value: 2560,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 1440 });
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  });

  test("picks the smallest image that fills the viewport in the selected format", () => {
    expect(getZoomSrc(createImage("http://localhost/static/a/960.webp"))).toBe(
      "/static/a/4080.webp",
    );
    expect(getZoomSrc(createImage("http://localhost/static/a/960.jpg"))).toBe("/static/a/1920.jpg");
  });

  test("is limited by the viewport height", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 528 });
    expect(getZoomSrc(createImage("http://localhost/static/a/960.webp"))).toBe(
      "/static/a/960.webp",
    );
  });

  test("returns undefined for images without a srcset", () => {
    document.body.innerHTML = `<img src="/a.jpg">`;
    expect(getZoomSrc(document.querySelector("img") as HTMLImageElement)).toBeUndefined();
  });
});
