import { useState } from "react";

/**
 * A writer's picture that moves on to the next one whenever a picture fails
 * to load: many photos linked from the school's website have been taken
 * down, and a broken image in a byline looks worse than the site logo.
 * The list comes from authorPhotos() and always ends with the logo.
 *
 * Give it a key made from the list, so a different list starts from the top.
 */
export function AuthorPhoto({
  photos, alt, className, loading,
}: {
  photos: string[];
  alt: string;
  className?: string;
  loading?: "lazy" | "eager";
}) {
  const [tried, setTried] = useState(0);
  return (
    <img
      src={photos[Math.min(tried, photos.length - 1)]}
      alt={alt}
      className={className}
      loading={loading}
      onError={() => setTried((n) => (n < photos.length - 1 ? n + 1 : n))}
    />
  );
}
