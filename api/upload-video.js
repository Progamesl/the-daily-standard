/**
 * POST /api/upload-video
 *
 * A short-lived link the admin uses to upload a video clip straight to
 * Cloudflare R2.
 *
 * Photos go through /api/upload-image, which receives the file itself. Video
 * cannot: Vercel refuses any request body over 4.5 MB, and a ten-second clip
 * from a phone is usually 10-60 MB. So instead the browser asks here for a
 * signed PUT link, valid for 15 minutes and for one new file name only, and
 * sends the clip to R2 directly. (Clips under 4 MB still go through
 * /api/upload-image, which needs no setup at all.)
 *
 * For the direct upload to work, the R2 bucket has to accept PUT requests
 * from the site, which is a one-time CORS setting in Cloudflare. See
 * docs/VIDEO_UPLOADS.md.
 *
 * Only an active staff account may ask: the request carries the signed-in
 * user's Supabase access token, checked against admin_users.
 *
 * Request:  { type: "video/mp4", size: 12345678 }
 *           Authorization: Bearer <supabase access token>
 * Response: { uploadUrl, url, headers: { "Content-Type": type } }
 *
 * Env: R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_S3_ENDPOINT, R2_BUCKET,
 *      VITE_R2_PUBLIC_BASE_URL, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY,
 *      SUPABASE_SERVICE_ROLE_KEY (optional; the user's own token is used otherwise)
 */

import { createClient } from '@supabase/supabase-js';
import { createHash, createHmac, randomUUID } from 'crypto';

const {
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_BUCKET = 'octagon-images',
  R2_S3_ENDPOINT,
  VITE_R2_PUBLIC_BASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
} = process.env;
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';

/** The clip types every current browser can be handed, by file extension. */
export const VIDEO_TYPES = {
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-m4v': '.m4v',
};
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const LINK_SECONDS = 15 * 60;

/** URI-encode as AWS Signature Version 4 requires (RFC 3986, nothing left out). */
const encode = (s) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const hmac = (key, s) => createHmac('sha256', key).update(s).digest();

/**
 * A pre-signed S3 request (AWS Signature Version 4, query-string form), which
 * R2 accepts. `headers` are signed too, so the request must carry them with
 * exactly these values. Written out rather than adding the AWS presigner
 * package for one function; src/test/storyMedia.test.ts checks it against
 * the worked example in AWS's documentation.
 */
export function presignUrl({
  method,
  url,
  accessKeyId,
  secretAccessKey,
  region = 'auto',
  expiresIn = LINK_SECONDS,
  headers = {},
  now = new Date(),
}) {
  const target = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;

  const signed = { host: target.host };
  for (const [k, v] of Object.entries(headers)) signed[k.toLowerCase()] = String(v).trim();
  const names = Object.keys(signed).sort();
  const signedHeaders = names.join(';');

  const query = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresIn),
    'X-Amz-SignedHeaders': signedHeaders,
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${encode(k)}=${encode(query[k])}`)
    .join('&');
  const path = target.pathname.split('/').map((s) => encode(decodeURIComponent(s))).join('/');

  const canonicalRequest = [
    method,
    path,
    canonicalQuery,
    names.map((k) => `${k}:${signed[k]}\n`).join(''),
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');

  return `${target.protocol}//${target.host}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** Whether the bearer of this request is an active staff account. */
async function staffMember(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return { status: 401, error: 'Sign in again to upload video.' };

  // With the service key, read the account directly; without it, read it as
  // the signed-in user, which row-level security allows for their own row.
  const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    ...(SUPABASE_SERVICE_ROLE_KEY ? {} : { global: { headers: { Authorization: `Bearer ${token}` } } }),
  });
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) return { status: 401, error: 'Your session has expired. Sign in again.' };

  const { data: profile } = await db.from('admin_users').select('active').eq('id', data.user.id).maybeSingle();
  if (!profile?.active) return { status: 403, error: 'Only staff accounts can upload video.' };
  return null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_S3_ENDPOINT || !VITE_R2_PUBLIC_BASE_URL) {
    return res.status(500).json({ error: 'R2 is not configured on the server.' });
  }
  if (!SUPABASE_URL || !(SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY)) {
    return res.status(500).json({ error: 'Supabase is not configured on the server.' });
  }

  try {
    const refused = await staffMember(req);
    if (refused) return res.status(refused.status).json({ error: refused.error });

    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { body = {}; }
    }
    const type = String(body?.type || '').split(';')[0].trim().toLowerCase();
    const size = Number(body?.size);
    const ext = VIDEO_TYPES[type];
    if (!ext) return res.status(400).json({ error: 'Upload an MP4, MOV or WEBM video.' });
    if (!Number.isFinite(size) || size <= 0) return res.status(400).json({ error: 'The clip is empty.' });
    if (size > MAX_VIDEO_BYTES) {
      return res.status(413).json({ error: `Clips can be up to ${MAX_VIDEO_BYTES / 1024 / 1024} MB.` });
    }

    const key = `videos/${randomUUID()}${ext}`;
    const uploadUrl = presignUrl({
      method: 'PUT',
      url: `${R2_S3_ENDPOINT.replace(/\/$/, '')}/${R2_BUCKET}/${key}`,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      headers: { 'content-type': type },
    });
    return res.status(200).json({
      uploadUrl,
      url: `${VITE_R2_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}`,
      headers: { 'Content-Type': type },
    });
  } catch (err) {
    console.error('[upload-video]', err);
    return res.status(500).json({ error: err?.message || 'Could not start the upload.' });
  }
}
