export function workspaceUrl(origin, action, query = {}) {
  const url = new URL('/Files/Controllers/ControllersAll.php', origin);
  url.search = new URLSearchParams({main: 'Workspace', container: `Workspace${action}Controller`, ...query});
  return url.href;
}

// Workspace writes have a different CSRF scope from normal panel forms.
// Obtain it from the same signed-in request context immediately before the write.
export async function workspaceCsrf(request, origin) {
  const response = await request.get(workspaceUrl(origin, 'Bootstrap'), {
    maxRedirects: 0, timeout: 12000, headers: {'Cache-Control': 'no-store'}
  });
  const data = response.ok() ? await response.json().catch(() => null) : null;
  if (data?.status !== 'success' || typeof data.csrf !== 'string' || !/^[\x21-\x7e]{1,1000}$/.test(data.csrf)) {
    throw Error('The Templates editor could not verify the session.');
  }
  return data.csrf;
}
