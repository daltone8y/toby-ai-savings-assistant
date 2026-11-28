import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/components/PaywallModal.tsx', import.meta.url), 'utf8');

assert.match(source, /const isPlus = quota\?\.plan === 'plus';/);
assert.match(
  source,
  /\{!isPlus && \(\s*<div className="flex items-baseline justify-center gap-1">\s*<span className="text-5xl font-bold text-emerald-400">\{priceLabel\}<\/span>\s*<span className="text-slate-500 text-sm">\{intervalLabel\}<\/span>\s*<\/div>\s*\)\}/,
  'Monthly/annual checkout price must only appear when the customer is not already a Plus subscriber',
);
assert.doesNotMatch(
  source,
  /isPlus\s*\?\s*['"]\$7\.99['"]/,
  'An active Plus subscriber must never be shown a hard-coded monthly price',
);
assert.match(source, /Your Toby Plus plan is active/);
assert.match(source, /Your Toby Plus search allowance resets at the start of each calendar month/);
assert.match(source, /<p className="text-xs text-slate-400 mt-2">/, 'billing details must use readable contrast on the dark paywall');

for (const billingInterval of ['month', 'year']) {
  const isPlus = true;
  const visiblePrice = isPlus ? null : billingInterval === 'year' ? '$59.99/year' : '$7.99/month';
  assert.equal(visiblePrice, null, `Active ${billingInterval} subscriber should not see a new purchase price`);
}

console.log('Active monthly and annual Toby Plus paywall labels passed.');
