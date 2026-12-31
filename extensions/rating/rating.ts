import * as sdk from "kb-ext-sdk";

if (sdk.validationChecks !== true) throw new Error("Rating needs a newer kb: update kb first");

export { declaration } from "./rating/rating.ts";
