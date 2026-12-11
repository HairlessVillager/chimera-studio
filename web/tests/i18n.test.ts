import { expect, test } from "bun:test";
import { messages, preferredLocale } from "../src/i18n.ts";

test("a supported preference wins, then the first supported browser language, then Chinese", () => {
  expect(preferredLocale("en", ["zh-CN"])).toBe("en");
  expect(preferredLocale(null, ["fr", "en-GB", "zh-CN"])).toBe("en");
  expect(preferredLocale("invalid", ["zh-Hans", "en"])).toBe("zh-CN");
  expect(preferredLocale(null, ["de"])).toBe("zh-CN");
  for (const [locale, region] of [["ja", "ja-JP"], ["ko", "ko-KR"], ["ru", "ru-RU"]] as const) {
    expect(preferredLocale(null, ["de", region, "en"])).toBe(locale);
    expect(preferredLocale(locale, ["en"])).toBe(locale);
  }
});

test("Russian counts use the noun form for the number being displayed", () => {
  expect(messages.ru.rendered(1)).toBe("Готово: 1 фраза");
  expect(messages.ru.rendered(22)).toBe("Готово: 22 фразы");
  expect(messages.ru.rendered(11)).toBe("Готово: 11 фраз");
  expect(messages.ru.beats(1.5)).toBe("1,5 доли");
});
