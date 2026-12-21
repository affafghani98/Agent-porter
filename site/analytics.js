// Anonymous visit counts (Vercel Web Analytics) and page-speed numbers (Vercel Speed
// Insights), only on the hosted site. Both scripts are served from this site's own
// origin, so the page's CSP allows them.
if (location.hostname.endsWith(".vercel.app")) {
  for (const src of ["/_vercel/insights/script.js", "/_vercel/speed-insights/script.js"]) {
    const script = document.createElement("script");
    script.defer = true;
    script.src = src;
    document.head.append(script);
  }
}
