// src/renderer/lib/home-suggestions-refresh.js — whether opening Home or the
// Recommendations page asks the AI provider for a new batch of Shuffleupagus
// suggestions.
//
// By default the suggestions on screen stay until the user presses Refresh
// (the button in the Recommendations page's filter bar); the "Refresh
// Shuffleupagus suggestions on every visit" setting
// (`home_suggestions_auto_refresh`) brings back a new batch per visit. A page
// with nothing to show fetches on its own rather than waiting for a press or
// the setting.

function shouldAutoRefreshHomeSuggestions({ autoRefresh, suggestions } = {}) {
  if (autoRefresh) return true;
  return !(suggestions && Array.isArray(suggestions.albums) && suggestions.albums.length > 0);
}

module.exports = { shouldAutoRefreshHomeSuggestions };
