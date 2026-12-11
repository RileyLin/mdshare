import { Flow } from './templates/Flow.jsx';
import { Compare } from './templates/Compare.jsx';
import { Timeline } from './templates/Timeline.jsx';
import { Architecture } from './templates/Architecture.jsx';
import { Metaphor } from './templates/Metaphor.jsx';

// template name -> component. Shared by the Remotion CLI (Scene.jsx) and the :::motion island.
export const TEMPLATE_COMPONENTS = { flow: Flow, compare: Compare, timeline: Timeline, architecture: Architecture, metaphor: Metaphor };
