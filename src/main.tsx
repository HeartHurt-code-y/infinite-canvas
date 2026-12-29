import "@xyflow/react/dist/style.css";
import { renderApp } from "./renderApp";
import { createEntryUrl, resolveCurrentEntry } from "./features/create/createEntry";
import { CanvasWorkspace } from "./features/workspace/CanvasWorkspace";

if (resolveCurrentEntry() === "create") window.location.replace(createEntryUrl());
else renderApp(<CanvasWorkspace />);
