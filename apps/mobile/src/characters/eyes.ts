// Written by scripts/export-characters.cjs. Positions and radii are fractions of the square artwork; tilt is in radians.
export interface EyeArt {
  readonly x: number; readonly y: number; readonly rx: number; readonly ry: number; readonly tilt: number;
  readonly shineX: number; readonly shineY: number; readonly shineR: number;
}

export const eyes = {
  square: [
    {
      x: 0.3958,
      y: 0.5071,
      rx: 0.0563,
      ry: 0.0905,
      tilt: -0.0467,
      shineX: 0.4084,
      shineY: 0.4503,
      shineR: 0.0147
    },
    {
      x: 0.6226,
      y: 0.4961,
      rx: 0.0556,
      ry: 0.0907,
      tilt: -0.0445,
      shineX: 0.635,
      shineY: 0.4399,
      shineR: 0.0148
    }
  ],
  round: [
    {
      x: 0.4076,
      y: 0.5116,
      rx: 0.0537,
      ry: 0.088,
      tilt: -0.0045,
      shineX: 0.4213,
      shineY: 0.456,
      shineR: 0.014
    },
    {
      x: 0.6206,
      y: 0.5087,
      rx: 0.0531,
      ry: 0.0878,
      tilt: -0.0108,
      shineX: 0.634,
      shineY: 0.453,
      shineR: 0.0141
    }
  ],
  cloud: [
    {
      x: 0.4205,
      y: 0.5686,
      rx: 0.0499,
      ry: 0.0805,
      tilt: -0.0239,
      shineX: 0.4324,
      shineY: 0.5181,
      shineR: 0.0131
    },
    {
      x: 0.6163,
      y: 0.5648,
      rx: 0.0484,
      ry: 0.0797,
      tilt: -0.0275,
      shineX: 0.6279,
      shineY: 0.5153,
      shineR: 0.0128
    }
  ],
  bean: [
    {
      x: 0.5234,
      y: 0.5293,
      rx: 0.0493,
      ry: 0.0811,
      tilt: -0.1363,
      shineX: 0.5306,
      shineY: 0.478,
      shineR: 0.0132
    },
    {
      x: 0.7022,
      y: 0.4955,
      rx: 0.0457,
      ry: 0.0777,
      tilt: -0.1293,
      shineX: 0.7084,
      shineY: 0.4471,
      shineR: 0.0126
    }
  ]
} as const satisfies Record<string, readonly [EyeArt, EyeArt]>;
