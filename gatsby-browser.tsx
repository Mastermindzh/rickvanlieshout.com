import "./src/assets/scss/main.scss";
import "./src/assets/scss/prism/github.scss";
import "./src/assets/scss/prism/prism-tomorrow.scss";

import { getZoomSrc } from "./src/utils";

export const onClientEntry = () => {
  // Runs in the capture phase, so the high resolution source is set before medium-zoom handles the click
  document.addEventListener(
    "click",
    (event) => {
      const image = event.target;
      if (
        image instanceof HTMLImageElement &&
        image.matches(".gatsby-resp-image-image:not(.medium-zoom-image--opened)")
      ) {
        const zoomSrc = getZoomSrc(image);
        if (zoomSrc) {
          image.setAttribute("data-zoom-src", zoomSrc);
        }
      }
    },
    { capture: true },
  );
};

export const onRouteUpdate = ({ location }: { location: { pathname: string } }) => {
  const elements = document.querySelectorAll("[data-url]");
  const currentUrl = `https://www.rickvanlieshout.com${location.pathname ?? ""}`;

  const setAttributeIfAvailable = (element: Element, elementIdentifier: string) => {
    if (element.hasAttribute(elementIdentifier)) {
      element.setAttribute(elementIdentifier, currentUrl);
    }
  };

  elements.forEach((element) => {
    setAttributeIfAvailable(element, "href");
    setAttributeIfAvailable(element, "content");
  });
};
