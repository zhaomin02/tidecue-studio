import { expect, test } from '@playwright/test';

test('offline rehearsal produces a caption and never calls a provider', async ({page}) => {
  const external: string[] = [];
  await page.route(/^https?:/, route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await page.goto('/');
  await expect(page.getByRole('heading', {name: '工作台.'})).toBeVisible();
  await page.getByRole('button', {name: '体验试播'}).click();
  await expect(page.getByText('你好，欢迎来到潮汐直播台。')).toBeVisible();
  await expect(page.getByText('离线试播 · 不进入直播')).toBeVisible();
  await expect(page.getByText('试播完成 · 你听到了测试音吗？')).toBeVisible({timeout: 8000});
  expect(external).toEqual([]);
});

test('portrait mode and compact navigation preserve the workspace', async ({page}) => {
  await page.setViewportSize({width: 820, height: 720});
  await page.goto('/');
  await page.getByRole('button', {name: '竖屏'}).click();
  await expect(page.getByText('1080 × 1920')).toBeVisible();
  await page.getByRole('button', {name: '设置直播间'}).click();
  await expect(page.getByRole('heading', {name: '首次设置.'})).toBeVisible();
  await expect(page.getByRole('button', {name: '选择旧配置…'})).toBeVisible();
});
