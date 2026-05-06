const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!baseUrl || !anonKey || !serviceRoleKey) {
  console.error("Missing required env vars for Supabase test.");
  console.error(
    "Required: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY",
  );
  process.exit(1);
}

async function testWithKey(label, key) {
  const url = `${baseUrl}/rest/v1/invite_codes?select=*&limit=1`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
  });

  let parsedBody;
  const text = await res.text();
  try {
    parsedBody = JSON.parse(text);
  } catch {
    parsedBody = text;
  }

  console.log(`\n[${label}] status=${res.status}`);
  if (typeof parsedBody === "string") {
    console.log(`[${label}] body=${parsedBody.slice(0, 300)}`);
  } else {
    console.log(`[${label}] body=${JSON.stringify(parsedBody).slice(0, 300)}`);
  }
}

console.log("Supabase real-use scenario test: select invite_codes (limit 1)");
console.log(`Project URL: ${baseUrl}`);

await testWithKey("ANON", anonKey);
await testWithKey("SERVICE_ROLE", serviceRoleKey);
