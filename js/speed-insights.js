// Vercel Speed Insights initialization
// This script initializes Vercel Speed Insights for the application
// Based on @vercel/speed-insights package

(function() {
  'use strict';
  
  // Check if we're in a browser environment
  if (typeof window === 'undefined') return;
  
  // Initialize the queue for Speed Insights
  function initQueue() {
    if (window.si) return;
    window.si = function(...params) {
      window.siq = window.siq || [];
      window.siq.push(params);
    };
  }
  
  // Inject the Speed Insights script
  function injectSpeedInsights() {
    initQueue();
    
    // Check if script is already loaded
    const scriptSrc = '/_vercel/speed-insights/script.js';
    if (document.head.querySelector(`script[src*="${scriptSrc}"]`)) {
      return;
    }
    
    // Create and append the script tag
    const script = document.createElement('script');
    script.src = scriptSrc;
    script.defer = true;
    script.dataset.sdkn = '@vercel/speed-insights';
    script.dataset.sdkv = '2.0.0';
    
    script.onerror = () => {
      console.log(
        `[Vercel Speed Insights] Failed to load script from ${scriptSrc}. Speed Insights is only available when deployed on Vercel.`
      );
    };
    
    document.head.appendChild(script);
  }
  
  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectSpeedInsights);
  } else {
    injectSpeedInsights();
  }
})();
