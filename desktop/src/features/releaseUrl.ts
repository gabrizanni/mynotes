/** Frees the copy of a recording that a player was given (`playableUrl` in rpc/native.ts); an address is left alone. */
export function releaseUrl(url: string | null): void {
  if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}
