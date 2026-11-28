// Starts Voice Studio for the HTTP tests. Run with the working directory set
// to a throwaway project folder: the Studio resolves voices/ and the reading
// script from process.cwd().
import { startStudio } from "../../../src/voice-clone/studio.js";

const url = await startStudio(Number(process.env.STUDIO_TEST_PORT));
console.log(`READY ${url}`);
