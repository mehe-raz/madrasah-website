// React লোড হওয়ার আগেই browser-এর install prompt ধরে রাখে।
// আলাদা ফাইল, কারণ CSP-তে inline script নিষিদ্ধ।
(function () {
  function notify() {
    window.dispatchEvent(new Event("pwa-install-change"));
  }
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    window.__installPrompt = e;
    notify();
  });
  window.addEventListener("appinstalled", function () {
    window.__installPrompt = null;
    window.__appInstalled = true;
    notify();
  });
})();
