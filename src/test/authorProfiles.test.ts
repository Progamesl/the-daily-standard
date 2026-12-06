import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import type { Author } from "@/data/seedData";
import { authorPhotos, isGeneratedAvatar, withProfile, NO_PHOTO } from "@/lib/authorProfiles";

const author = (over: Partial<Author>): Author => ({
  id: "", name: "", role: "Student Journalist", bio: "", image: "", ...over,
});

const INITIALS = "https://ui-avatars.com/api/?name=Maggie%20Nu%C3%B1ez-Aguilera&size=200";
const PHOTO = "https://cdn.example.com/maggie.jpg";

describe("byline photos from the writers' profiles", () => {
  it("gives a story's author the photo and bio from their profile, matched by id", () => {
    const profiles = [author({ id: "aniket-sarkar", name: "Aniket Sarkar", image: PHOTO, bio: "Reporter." })];
    const filled = withProfile(author({ id: "aniket-sarkar", name: "Aniket Sarkar" }), profiles);
    expect(filled).toMatchObject({ image: PHOTO, bio: "Reporter.", role: "Student Journalist" });
  });

  it("prefers a real photo, even one found by name under another id, to an initials picture", () => {
    const profiles = [
      author({ id: "80", name: "Maggie Nuñez-Aguilera", image: INITIALS }),
      author({ id: "maggie-nuez-aguilera", name: "Maggie Nuñez-Aguilera", image: PHOTO }),
    ];
    expect(withProfile(author({ id: "80", name: "Maggie Nuñez-Aguilera" }), profiles).image).toBe(PHOTO);
    expect(withProfile(author({ id: "80", name: "maggie nuñez-aguilera ", image: INITIALS }), profiles).image).toBe(PHOTO);
  });

  it("keeps what the story already has when it is a real photo, and changes nothing without a profile", () => {
    const own = author({ id: "a", name: "Sam Lee", image: "https://cdn.example.com/sam.jpg", bio: "Own bio" });
    expect(withProfile(own, [author({ id: "a", name: "Sam Lee", image: PHOTO, bio: "Other" })])).toBe(own);
    const stranger = author({ id: "z", name: "Nobody Known" });
    expect(withProfile(stranger, [author({ id: "a", name: "Sam Lee", image: PHOTO })])).toBe(stranger);
  });

  it("lists every picture to try, real photos first and the site logo last", () => {
    const profiles = [
      author({ id: "80", name: "Maggie Nuñez-Aguilera", image: INITIALS }),
      author({ id: "staff-1", name: "Maggie Nuñez-Aguilera", image: "https://school.example.com/gone.jpg" }),
      author({ id: "maggie-nuez-aguilera", name: "Maggie Nuñez-Aguilera", image: PHOTO }),
    ];
    expect(authorPhotos(author({ id: "80", name: "Maggie Nuñez-Aguilera", image: INITIALS }), profiles))
      .toEqual(["https://school.example.com/gone.jpg", PHOTO, INITIALS, NO_PHOTO]);
    expect(authorPhotos(author({ id: "z", name: "Nobody Known" }), profiles)).toEqual([NO_PHOTO]);
  });

  it("falls back to initials when that is all there is", () => {
    const profiles = [author({ id: "80", name: "Maggie Nuñez-Aguilera", image: INITIALS })];
    expect(withProfile(author({ id: "80", name: "Maggie Nuñez-Aguilera" }), profiles).image).toBe(INITIALS);
    expect(isGeneratedAvatar(INITIALS)).toBe(true);
    expect(isGeneratedAvatar(PHOTO)).toBe(false);
  });
});

describe("the publishing step's copy", () => {
  // api/sync-r2.js cannot import from src, so it keeps its own version.
  // Run it on the same cases so the two cannot drift apart unnoticed.
  const src = readFileSync("api/sync-r2.js", "utf8");
  const code = src.slice(src.indexOf("function isGeneratedAvatar"), src.indexOf("\nfunction rowToPublic"));
  const server = new Function(`${code}\nreturn { profileIndex, withProfiles };`)() as {
    profileIndex: (p: unknown[]) => unknown;
    withProfiles: (a: unknown, newsroom: unknown, archive: unknown) => { author: Author; coAuthors?: Author[] };
  };

  it("fills the author and co-authors, the newsroom's photos before the archive's", () => {
    const newsroom = server.profileIndex([
      { id: "aniket-sarkar", name: "Aniket Sarkar", image: PHOTO, bio: "Reporter." },
      { id: "maggie-nuez-aguilera", name: "Maggie Nuñez-Aguilera", image: "https://cdn.example.com/m2.jpg", bio: "Photo Editor." },
    ]);
    const archive = server.profileIndex([
      { id: "80", name: "Maggie Nuñez-Aguilera", image: INITIALS, bio: null },
      { id: "aniket-sarkar", name: "Aniket Sarkar", image: "https://school.example.com/gone.jpg", bio: "Old bio." },
    ]);
    const story = server.withProfiles({
      slug: "s",
      author: { id: "aniket-sarkar", name: "Aniket Sarkar", role: "Student Journalist", bio: "", image: "" },
      coAuthors: [{ id: "80", name: "Maggie Nuñez-Aguilera" }],
    }, newsroom, archive);
    expect(story.author).toMatchObject({ image: PHOTO, bio: "Reporter." });
    expect(story.coAuthors?.[0]).toMatchObject({ image: "https://cdn.example.com/m2.jpg", bio: "Photo Editor." });
  });

  it("leaves a writer nobody has a profile for as they were", () => {
    const empty = server.profileIndex([]);
    const story = server.withProfiles({ slug: "s", author: { id: "x", name: "Staff", image: "", bio: "" } }, empty, empty);
    expect(story.author).toMatchObject({ image: "", bio: "" });
    expect(story.coAuthors).toBeUndefined();
  });
});
