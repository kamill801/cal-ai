import type { ImageContentType } from "@cal-ai/shared";

export async function readMealImageBlob(uri: string): Promise<Blob> {
  const response = await fetch(uri);
  if (!response.ok) {
    throw new MealImageReadError(response.status);
  }
  return response.blob();
}

export function fallbackImageFileName(contentType: ImageContentType): string {
  switch (contentType) {
    case "image/jpeg":
      return "meal-photo.jpg";
    case "image/png":
      return "meal-photo.png";
    case "image/webp":
      return "meal-photo.webp";
  }
}

export class MealImageReadError extends Error {
  readonly status?: number;

  constructor(status?: number) {
    super("Selected meal image could not be read.");
    this.name = "MealImageReadError";
    this.status = status;
  }
}
