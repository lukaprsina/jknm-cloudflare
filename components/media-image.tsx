import type { ComponentProps } from "react";
import { thumbHashToDataURL } from "thumbhash";
import { image_src, type ImageSource, type ImageVariant } from "@/lib/media-url";

/** `thumbhash` is base64, as in the `media` table. */
const bytes_of = (thumbhash: string) =>
  Uint8Array.from(atob(thumbhash), (char) => char.charCodeAt(0));

/** Whether the pictured image has transparency: a flag bit in the ThumbHash header. */
export function is_transparent(thumbhash: string | null | undefined) {
  return thumbhash ? (bytes_of(thumbhash)[2]! & 0x80) !== 0 : false;
}

/**
 * Every article image on the site: the variant's URL, plus a blurred
 * placeholder behind it while the picture loads. A transparent image gets none,
 * as it would stay visible through the loaded picture. Other props go to the `<img>`.
 * Plain markup (no hooks), so it renders in server and client trees alike.
 */
export function MediaImage({
  image,
  variant,
  style,
  ...rest
}: {
  image: ImageSource;
  variant: ImageVariant;
} & Omit<ComponentProps<"img">, "src">) {
  return (
    // oxlint-disable-next-line next/no-img-element -- images skip the framework optimizer
    <img
      {...rest}
      src={image_src(image, variant)}
      style={
        image.thumbhash && !is_transparent(image.thumbhash)
          ? {
              backgroundImage: `url(${thumbHashToDataURL(bytes_of(image.thumbhash))})`,
              backgroundSize: "cover",
              ...style,
            }
          : style
      }
    />
  );
}
