// Back, forward and reload inside a model site's own window (portals.rs).
// It runs in the site's page, so it only uses the page's own history and has
// no way to reach SpoolBook. Built without innerHTML or <style>, which many
// sites' security rules (CSP, Trusted Types) refuse.
(function () {
  "use strict";
  if (window.top !== window) return;

  var bar = null;
  var buttons = {};

  function button(id, label, path, act) {
    var b = document.createElement("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.style.cssText = "all:initial;box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:36px;height:32px;border-radius:8px;cursor:pointer;color:#fff";
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.setAttribute("aria-hidden", "true");
    var p = document.createElementNS(ns, "path");
    p.setAttribute("d", path);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "2.2");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    svg.appendChild(p);
    b.appendChild(svg);
    b.addEventListener("pointerenter", function () { if (!b.disabled) b.style.background = "rgba(255,255,255,.18)"; });
    b.addEventListener("pointerleave", function () { b.style.background = "transparent"; });
    b.addEventListener("focus", function () { if (b.matches(":focus-visible")) b.style.outline = "2px solid #fff"; });
    b.addEventListener("blur", function () { b.style.outline = "none"; });
    b.addEventListener("click", act);
    buttons[id] = b;
    return b;
  }

  function enable(b, on) {
    b.disabled = !on;
    b.style.opacity = on ? "1" : ".35";
    b.style.cursor = on ? "pointer" : "default";
    if (!on) b.style.background = "transparent";
  }

  // Older web views can't say whether there is a page to go to: both stay on.
  function refresh() {
    var n = window.navigation;
    if (!bar || !n || typeof n.canGoBack !== "boolean") return;
    enable(buttons.back, n.canGoBack);
    enable(buttons.forward, n.canGoForward);
  }

  function build() {
    bar = document.createElement("div");
    bar.style.cssText = "all:initial;position:fixed;left:12px;bottom:12px;z-index:2147483647";
    var row = document.createElement("div");
    row.setAttribute("role", "toolbar");
    row.setAttribute("aria-label", "SpoolBook page controls");
    row.style.cssText = "display:flex;gap:2px;padding:4px;border-radius:12px;background:rgba(32,26,48,.92);border:1px solid rgba(255,255,255,.25);box-shadow:0 2px 10px rgba(0,0,0,.35)";
    row.appendChild(button("back", "Back", "M15 5l-7 7 7 7", function () { history.back(); }));
    row.appendChild(button("forward", "Forward", "M9 5l7 7-7 7", function () { history.forward(); }));
    row.appendChild(button("reload", "Reload", "M20 12a8 8 0 1 1-2.5-5.8M20 3v5h-5", function () { location.reload(); }));
    bar.attachShadow({ mode: "closed" }).appendChild(row);
  }

  // Sites that redraw their whole page drop the bar, so put it back.
  function keep() {
    if (!document.body) return;
    if (!bar) build();
    if (bar.parentNode !== document.body) document.body.appendChild(bar);
    refresh();
  }

  document.addEventListener("DOMContentLoaded", keep);
  window.addEventListener("pageshow", keep);
  if (window.navigation && window.navigation.addEventListener) window.navigation.addEventListener("currententrychange", refresh);
  window.setInterval(keep, 1000);
})();
