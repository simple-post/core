import { telegramDefaultHtml, telegramText } from "../src/validation/telegram-text";

it.each([
  ["Fish & chips", "Fish &amp; chips"],
  ["I <3 you", "I &lt;3 you"],
  ["a<b && c>d", "a&lt;b &amp;&amp; c&gt;d"],
  ["<b>R&D</b> & more", "<b>R&amp;D</b> &amp; more"],
  ["Tom &amp; Jerry & co", "Tom &amp; Jerry &amp; co"],
  ['<a href="https://x.test/?a=1&amp;b=2">link</a> > here', '<a href="https://x.test/?a=1&amp;b=2">link</a> &gt; here'],
  ["<script>x</script> <i>ok</i>", "&lt;script&gt;x&lt;/script&gt; <i>ok</i>"],
  ["<b>unclosed & bold", "&lt;b&gt;unclosed &amp; bold"],
  ["<b>already valid</b> &lt;", "<b>already valid</b> &lt;"],
])("sends %j without a format as %j", (text, html) => {
  expect(telegramDefaultHtml(text)).toBe(html);
  expect(telegramText(html, "HTML").error).toBeUndefined();
});
