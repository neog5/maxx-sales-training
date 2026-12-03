// Downloads everyone's LearnDash progress from the old WordPress portal as progress.json.
// Read-only: it only makes GET requests and changes nothing in WordPress.
//
// 1. Sign in to https://maxxorthoportal.com/wp-admin/ as an administrator.
// 2. Open the browser's developer tools (F12) → Console, paste this whole file, press Enter.
// 3. When it finishes, move the downloaded progress.json to tmp/wp-import/progress.json.
(async () => {
  const nonce = await (await fetch("/wp-admin/admin-ajax.php?action=rest-nonce", { credentials: "same-origin" })).text();
  if (!/^[a-f0-9]{10}$/.test(nonce.trim())) throw new Error("Not signed in to WordPress as an admin");

  const get = async (path) => {
    const items = [];
    for (let page = 1; ; page++) {
      const response = await fetch(`/wp-json/${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, {
        credentials: "same-origin",
        headers: { "X-WP-Nonce": nonce.trim() },
      });
      if (response.status === 400 && page > 1) break; // past the last page
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      const batch = await response.json();
      items.push(...batch);
      if (page >= Number(response.headers.get("X-WP-TotalPages") || 1)) break;
    }
    return items;
  };

  const users = await get("wp/v2/users?context=edit");
  const result = { exported_at: new Date().toISOString(), site: location.origin, users: [] };
  for (const [index, user] of users.entries()) {
    console.log(`${index + 1}/${users.length} ${user.email}`);
    result.users.push({
      id: user.id,
      email: user.email,
      name: user.name,
      roles: user.roles,
      registered: user.registered_date,
      course_progress: await get(`ldlms/v2/users/${user.id}/course-progress`),
      quiz_progress: await get(`ldlms/v2/users/${user.id}/quiz-progress`),
    });
  }

  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(result, null, 1)], { type: "application/json" }));
  link.download = "progress.json";
  link.click();
  console.log(`Done: ${result.users.length} people. Move progress.json to tmp/wp-import/.`);
})();
