# Video clips in stories

Editors add clips in the story editor under **Photos and video inside the story → Add a video clip**.
A story can have two clips, each up to 10 seconds and 100 MB, as MP4, MOV or WEBM. Readers press
play and hear the clip with sound. A YouTube link works too.

## How a clip is uploaded

- **Clips up to 4 MB** go through `/api/upload-image`, the same route photos use. They need no setup.
- **Bigger clips** cannot go that way, because Vercel refuses any request over 4.5 MB. The editor asks
  `/api/upload-video` for a signed upload link instead. The link is valid for 15 minutes and is only
  given to a signed-in, active staff account. The browser then sends the clip straight to the
  `octagon-images` R2 bucket.

Clips are stored under `videos/` in the bucket and served from the same public address as photos.

## One-time setup: let the site upload to the bucket

The browser can only send a clip straight to R2 if the bucket allows it (CORS). Until this is set,
clips over 4 MB fail with "The clip did not reach Cloudflare".

1. Cloudflare dashboard → **R2** → **octagon-images** → **Settings** → **CORS policy** → **Add CORS policy** (or **Edit**).
2. Paste this and save:

```json
[
  {
    "AllowedOrigins": [
      "https://www.scdsoctagon.net",
      "https://scdsoctagon.net",
      "http://localhost:8080"
    ],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

If the bucket already has a CORS policy, add this rule to the list rather than replacing what is
there. To upload from another address (a Vercel preview, say), add that address to `AllowedOrigins`.

Nothing else is needed. `/api/upload-video` uses the R2 and Supabase environment variables the
site already has.

## Tips for editors

- **MP4 plays in every browser.** iPhone videos are often HEVC `.mov` files, which most browsers play
  but some older ones do not. On iPhone, *Settings → Camera → Formats → Most Compatible* records MP4.
- **Trim first.** On a phone: open the clip, tap Edit and drag the ends. Clips over 10 seconds are refused.
- **Smaller is faster for readers.** A clip exported at 1080p is usually under 20 MB.
