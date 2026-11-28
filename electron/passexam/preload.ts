import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("passExam", {
  isSignedIn: (): Promise<boolean> => ipcRenderer.invoke("passexam:is-signed-in"),
  signIn: (email: string, password: string): Promise<boolean> => ipcRenderer.invoke("passexam:sign-in", email, password),
  results: () => ipcRenderer.invoke("passexam:results"),
});
