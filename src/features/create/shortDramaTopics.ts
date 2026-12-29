import { frontendAssetPaths } from "../../lib/frontendAssets";
import catalog from "./drama-topic-data/catalog.json";

export type DramaTopicItem = (typeof catalog.items)[number];
export const dramaTopicItems = catalog.items;

export function dramaTopicCover(fileName: string) {
  return fileName ? `${frontendAssetPaths.shortDramaTopics}${encodeURIComponent(fileName)}` : undefined;
}

export function dramaTopicReference(topic: DramaTopicItem) {
  return [
    `《${topic.originalTitle || topic.title}》`,
    topic.logline, topic.synopsis, topic.characters, topic.sellingPoints,
  ].filter(Boolean).join("\n\n");
}
