const isLabel = (value) => typeof value === 'string' && value.trim().length > 0;

/** Read only the UI messages included in the SDK's static control bundle. */
export function getControlMessages(uiMessages, locale) {
  // Atlos now keeps the localized legal label in its binding document links.
  const termsOfService =
    locale === 'en-US'
      ? 'Terms of Services'
      : locale === 'zh-CN'
        ? '服务条款'
        : locale === 'zh-HK'
          ? '服務條款'
          : uiMessages.locator?.binding?.docsLinks?.match(/<a href=["']\{tos\}["']>([^<]+)<\/a>/)?.[1];
  const messages = {
    layerSelect: uiMessages.mapControls?.layerSelect,
    ...(uiMessages.mapControls?.satellite ? { satellite: uiMessages.mapControls.satellite } : {}),
    zoomIn: uiMessages.settings?.shortcuts?.zoomIn,
    zoomOut: uiMessages.settings?.shortcuts?.zoomOut,
    brandName: uiMessages.meta?.title,
    termsOfService,
  };
  if (!Object.values(messages).every(isLabel)) {
    throw new Error(`Missing Atlos control messages for locale: ${locale}`);
  }
  const optional = {
    layerPreview: uiMessages.mapControls?.layerPreview,
    mainMap: uiMessages.mapControls?.mainMap,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (isLabel(value)) messages[key] = value;
  }
  return messages;
}
