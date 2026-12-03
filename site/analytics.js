// Anonymous visit counts through Vercel Web Analytics, only on the hosted site.
// The script is served from this site's own origin, so the page's CSP allows it.
if (location.hostname.endsWith(".vercel.app")) {
  const script = document.createElement("script");
  script.defer = true;
  script.src = "/_vercel/insights/script.js";
  document.head.append(script);
}
