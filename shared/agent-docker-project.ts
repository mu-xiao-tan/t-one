export function dockerProjectKey({ project, name }: { readonly project: string | null; readonly name: string }) {
  return project ? `compose:${project}` : `container:${name}`;
}
