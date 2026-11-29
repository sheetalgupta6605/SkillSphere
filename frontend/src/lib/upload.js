import { apiClient } from "./api";

export async function uploadWithProgress(path, body, onProgress = () => {}) {
  const response = await apiClient.post(path, body, {
    onUploadProgress: (event) => {
      if (event.total) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    },
  });

  return response.data;
}
