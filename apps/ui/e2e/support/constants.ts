// Shared with playwright.config.ts. The build under test is the served
// image's configuration: VITE_API_BASE_URL is unset, so the UI calls the API
// on its own origin (`/api/v1/*`) and every spec that mocks network calls
// targets the preview server's origin via page.route
// (docs/ui-design/06_UIテスト戦略.md §6 「Mock API E2E」).
export const PREVIEW_PORT = 4173;
export const PREVIEW_ORIGIN = `http://127.0.0.1:${PREVIEW_PORT}`;
export const API_BASE_URL = PREVIEW_ORIGIN;
export const CATALOG_URL = `${API_BASE_URL}/api/v1/battle-simulation-catalog`;
export const SIMULATION_URL = `${API_BASE_URL}/api/v1/battle-simulations`;
export const TACTICAL_EXERCISE_URL = `${API_BASE_URL}/api/v1/tactical-exercises`;
export const TACTICAL_EXERCISE_EVALUATION_URL = `${API_BASE_URL}/api/v1/tactical-exercise-evaluations`;
export const TOTAL_WAR_URL = `${API_BASE_URL}/api/v1/total-war-simulations`;
export const COMBINED_EXERCISE_URL = `${API_BASE_URL}/api/v1/combined-exercise-simulations`;
export const COMBINED_EXERCISE_EVALUATION_URL = `${API_BASE_URL}/api/v1/combined-exercise-evaluations`;
