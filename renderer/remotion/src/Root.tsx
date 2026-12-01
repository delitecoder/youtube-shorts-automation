import React from "react";
import { Composition } from "remotion";
import { Card, CardProps } from "./Card";

// One composition for the title card, the end card and the thumbnail still. Size and length come from the props.
const defaults: CardProps = { kind: "intro", title: "HOW IT WORKS", subtitle: "", width: 1080, height: 1920, seconds: 1.6, brand: "DELITECODER" };
export const Root: React.FC = () => (
  <Composition
    id="Card"
    component={Card}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={48}
    defaultProps={defaults}
    calculateMetadata={({ props }) => ({
      width: props.width, height: props.height, durationInFrames: Math.max(1, Math.round(props.seconds * 30)),
    })}
  />
);
