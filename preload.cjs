"use strict";
const {contextBridge,ipcRenderer} = require("electron");
contextBridge.exposeInMainWorld("desk",{
	run:(key,value)=>ipcRenderer.invoke("ornament:run",key,value),
	pin:request=>ipcRenderer.invoke(request?"desk:taskbarPin":"desk:taskbarStatus"),
	observe:fn=>ipcRenderer.on("ornament:update",(_,data)=>fn(data)),
});
