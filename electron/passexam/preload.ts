import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("passExam", {
  isSignedIn: (): Promise<boolean> => ipcRenderer.invoke("passexam:is-signed-in"),
  authenticate: (mode: "login" | "register", email: string, password: string): Promise<{ success: boolean; message?: string }> =>
    ipcRenderer.invoke("passexam:authenticate", mode, email, password),
  results: () => ipcRenderer.invoke("passexam:results"),
  onShowResults: (callback: () => void): void => {
    ipcRenderer.on("passexam:show-results", () => callback());
  },
});
