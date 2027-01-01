// Where to write to or follow the author, given for publishing: the footer of every page and the end of the home page's
// About show these. It belongs with src/config.ts and stands beside it because kosa-admin's package carries that file,
// and its check (scripts/admin/pack.mjs) lets no email address into the package. Plain data, as config.ts is.
export const contact = {
  email: 'chengcheng.helloworld@gmail.com',
  x: 'https://x.com/KosaTomoro',
  youtube: 'https://www.youtube.com/@KosaTomoro',
} as const;
