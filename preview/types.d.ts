declare module 'virtual:preview-data' {
  interface Priced { slug: string; price_usd: number }
  const data: { config: { licenses: Priced[]; services: Priced[] }; beats: { beats: Array<{ preview_audio_url: string }> }; order: { order: { order_number: string } }; vault: unknown; admin: Record<string, unknown> };
  export default data;
}
/** True in the studio build, false in the build for customers. */
declare const __STUDIO__: boolean;
