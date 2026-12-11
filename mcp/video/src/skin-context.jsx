import { createContext, useContext } from 'react';

// The token context every template reads (useSkin). Two providers fill it: skin.jsx (Remotion CLI,
// headless page) and player-skin.jsx (the :::motion island, the reader's live page).
export const SkinContext = createContext(null);
export const useSkin = () => useContext(SkinContext);
