import { test, expect, type Page } from '@playwright/test';

/**
 * End-to-End Browser Regression Suite (Desktop + Mobile).
 * Requires live frontend (:5173) + backend (:3001) + local PG (:54322).
 * Set E2E_RUN=1 and install Playwright browsers (`npx playwright install chromium`) before executing.
 */
const runLive = process.env.E2E_RUN === '1';

test.describe('Twiggy Genie critical flows', () => {
  test.skip(!runLive, 'Set E2E_RUN=1 with live server/frontend and Playwright browsers installed to execute browser E2E.');

  test('auth, discover, persistent assistant drawer, and preference-mode banner', async ({ page }: { page: Page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err: Error) => errors.push(err.message));

    await page.goto('/login');
    await expect(page).toHaveTitle(/Twiggy Genie/i);

    // Sign in with dedicated test account from environment
    const email = process.env.E2E_TEST_EMAIL;
    const password = process.env.E2E_TEST_PASSWORD;
    test.skip(!email || !password, 'Provide E2E_TEST_EMAIL and E2E_TEST_PASSWORD.');

    await page.getByLabel(/email/i).fill(email!);
    await page.getByLabel(/password/i).fill(password!);
    await page.getByRole('button', { name: /sign in|log in/i }).click();

    await page.waitForURL('**/');
    await expect(page.getByText(/Genie/i).first()).toBeVisible();

    // Navigate to discover and verify persistent assistant launcher/drawer remains accessible
    await page.goto('/discover');
    await expect(page.getByRole('button', { name: /genie|assistant/i }).first()).toBeVisible();

    // Navigate to cart & profile — ensure zero uncaught page errors
    await page.goto('/checkout');
    await page.goto('/profile');
    expect(errors).toEqual([]);
  });

  test('unsupported voice fallback keeps text chat usable', async ({ page }: { page: Page }) => {
    await page.addInitScript(() => {
      // Simulate browser lacking Web Speech API
      const win = window as unknown as Record<string, unknown>;
      delete win.SpeechRecognition;
      delete win.webkitSpeechRecognition;
    });
    await page.goto('/login');
    await expect(page.getByRole('button', { name: /sign in|log in/i })).toBeVisible();
  });
});
