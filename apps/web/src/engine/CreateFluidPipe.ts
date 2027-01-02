import type { BlockStateInfo } from '@wmp/protocol';
import type { BakedElement } from '../lib/assets';

// Extracted verbatim from create-1.21.1-6.0.10.jar (assets/create/models/block/fluid_pipe/*)
export const CREATE_FLUID_PIPE_PARTIALS: Record<string, BakedElement[]> = {
  "casing": [
    {
      "from": [
        3,
        3,
        3
      ],
      "to": [
        13,
        13,
        13
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            1,
            11,
            6,
            16
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            1,
            11,
            6,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            1,
            11,
            6,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            1,
            11,
            6,
            16
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            1,
            11,
            6,
            16
          ]
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            1,
            11,
            6,
            16
          ]
        }
      }
    }
  ],
  "connection/down": [
    {
      "from": [
        4,
        0,
        4
      ],
      "to": [
        12,
        4,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            6,
            4,
            8
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            6,
            4,
            8
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            0,
            8
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            0,
            8
          ]
        }
      }
    }
  ],
  "connection/east": [
    {
      "from": [
        12,
        4,
        4
      ],
      "to": [
        16,
        12,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            6,
            4,
            8
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            8,
            4,
            6
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            8,
            4,
            6
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            6,
            4,
            8
          ],
          "rot": 270
        }
      }
    }
  ],
  "connection/north": [
    {
      "from": [
        4,
        4,
        0
      ],
      "to": [
        12,
        12,
        4
      ],
      "faces": {
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            0,
            4,
            2
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            2,
            4,
            0
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            2,
            4,
            0
          ],
          "rot": 180
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            0,
            4,
            2
          ],
          "rot": 180
        }
      }
    }
  ],
  "connection/south": [
    {
      "from": [
        4,
        4,
        12
      ],
      "to": [
        12,
        12,
        16
      ],
      "faces": {
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            6,
            4,
            8
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            8,
            4,
            6
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            8,
            4,
            6
          ],
          "rot": 180
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            6,
            4,
            8
          ],
          "rot": 180
        }
      }
    }
  ],
  "connection/up": [
    {
      "from": [
        4,
        12,
        4
      ],
      "to": [
        12,
        16,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            0,
            4,
            2
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            0,
            4,
            2
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            0,
            2
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            0,
            2
          ]
        }
      }
    }
  ],
  "connection/west": [
    {
      "from": [
        0,
        4,
        4
      ],
      "to": [
        4,
        12,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            0,
            4,
            2
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            2,
            4,
            0
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            2,
            4,
            0
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            0,
            0,
            4,
            2
          ],
          "rot": 270
        }
      }
    }
  ],
  "drain/down": [
    {
      "from": [
        4.95,
        -3.95,
        4.95
      ],
      "to": [
        11.05,
        -0.95,
        11.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 90
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            13,
            8,
            16,
            11
          ],
          "rot": 180
        }
      }
    },
    {
      "from": [
        2.95,
        -1.1,
        2.95
      ],
      "to": [
        13.05,
        2,
        13.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ],
          "rot": 90
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ],
          "rot": 90
        }
      }
    }
  ],
  "drain/east": [
    {
      "from": [
        16.95,
        4.95,
        4.95
      ],
      "to": [
        19.95,
        11.05,
        11.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 180
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            13,
            8,
            16,
            11
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ]
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ]
        }
      }
    },
    {
      "from": [
        14,
        2.95,
        2.95
      ],
      "to": [
        17.1,
        13.05,
        13.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9,
            16
          ]
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ]
        }
      }
    }
  ],
  "drain/north": [
    {
      "from": [
        2.95,
        2.95,
        -1.1
      ],
      "to": [
        13.05,
        13.05,
        2
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            11,
            10.5,
            16
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ],
          "rot": 90
        }
      }
    },
    {
      "from": [
        4.95,
        4.95,
        -3.95
      ],
      "to": [
        11.05,
        11.05,
        -0.95
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            13,
            8,
            16,
            11
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 180
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 270
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            12,
            8,
            13.5,
            11
          ],
          "rot": 90
        }
      }
    }
  ],
  "drain/south": [
    {
      "from": [
        4.95,
        4.95,
        16.95
      ],
      "to": [
        11.05,
        11.05,
        19.95
      ],
      "faces": {
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            8,
            13,
            11
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 180
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 270
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 90
        }
      }
    },
    {
      "from": [
        2.95,
        2.95,
        14
      ],
      "to": [
        13.05,
        13.05,
        17.1
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            11,
            11,
            16
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            11,
            10.5,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            11,
            11,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9,
            16
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ],
          "rot": 90
        }
      }
    }
  ],
  "drain/up": [
    {
      "from": [
        2.95,
        14,
        2.95
      ],
      "to": [
        13.05,
        17.1,
        13.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            11,
            11,
            16
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            11,
            11,
            16
          ],
          "rot": 90
        }
      }
    },
    {
      "from": [
        4.95,
        16.95,
        4.95
      ],
      "to": [
        11.05,
        19.95,
        11.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 90
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            13,
            11,
            16,
            8
          ],
          "rot": 180
        }
      }
    }
  ],
  "drain/west": [
    {
      "from": [
        -1.1,
        2.95,
        2.95
      ],
      "to": [
        2,
        13.05,
        13.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            16,
            9,
            11
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            11,
            11,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            11,
            10.5,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            11,
            11,
            16
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            11,
            10.5,
            16
          ]
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            9,
            16,
            10.5,
            11
          ]
        }
      }
    },
    {
      "from": [
        -3.95,
        4.95,
        4.95
      ],
      "to": [
        -0.95,
        11.05,
        11.05
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ],
          "rot": 180
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            16,
            8,
            13,
            11
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ]
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            13.5,
            8,
            12,
            11
          ]
        }
      }
    }
  ],
  "rim/down": [
    {
      "from": [
        3,
        0,
        3
      ],
      "to": [
        13,
        2,
        13
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ],
          "rot": 90
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ],
          "rot": 270
        }
      }
    }
  ],
  "rim/east": [
    {
      "from": [
        14,
        3,
        3
      ],
      "to": [
        16,
        13,
        13
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ],
          "rot": 180
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ]
        }
      }
    }
  ],
  "rim/north": [
    {
      "from": [
        3,
        3,
        0
      ],
      "to": [
        13,
        13,
        2
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ],
          "rot": 270
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ],
          "rot": 270
        }
      }
    }
  ],
  "rim/south": [
    {
      "from": [
        3,
        3,
        14
      ],
      "to": [
        13,
        13,
        16
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ],
          "rot": 270
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ],
          "rot": 270
        }
      }
    }
  ],
  "rim/up": [
    {
      "from": [
        3,
        14,
        3
      ],
      "to": [
        13,
        16,
        13
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ],
          "rot": 270
        }
      }
    }
  ],
  "rim/west": [
    {
      "from": [
        0,
        3,
        3
      ],
      "to": [
        2,
        13,
        13
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            11,
            11,
            16,
            16
          ]
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            10.5,
            11,
            9.5,
            16
          ],
          "rot": 180
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            9.5,
            16,
            10.5,
            11
          ]
        }
      }
    }
  ],
  "rim_connector/down": [
    {
      "from": [
        4,
        0,
        4
      ],
      "to": [
        12,
        4,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            8,
            8
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            8,
            8
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            8,
            6,
            4,
            8
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            8,
            6,
            4,
            8
          ]
        }
      }
    }
  ],
  "rim_connector/east": [
    {
      "from": [
        12,
        4,
        4
      ],
      "to": [
        16,
        12,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            8,
            8
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            8,
            8,
            6
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            8,
            8,
            6
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            8,
            8
          ],
          "rot": 270
        }
      }
    }
  ],
  "rim_connector/north": [
    {
      "from": [
        4,
        4,
        0
      ],
      "to": [
        12,
        12,
        4
      ],
      "faces": {
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            8,
            2
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            2,
            8,
            0
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            2,
            8,
            0
          ],
          "rot": 180
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            8,
            2
          ],
          "rot": 180
        }
      }
    }
  ],
  "rim_connector/south": [
    {
      "from": [
        4,
        4,
        12
      ],
      "to": [
        12,
        12,
        16
      ],
      "faces": {
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            8,
            8
          ],
          "rot": 90
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            8,
            8,
            6
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            8,
            8,
            6
          ],
          "rot": 180
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            6,
            8,
            8
          ],
          "rot": 180
        }
      }
    }
  ],
  "rim_connector/up": [
    {
      "from": [
        4,
        12,
        4
      ],
      "to": [
        12,
        16,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            8,
            2
          ]
        },
        "east": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            8,
            2
          ]
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            8,
            0,
            4,
            2
          ]
        },
        "west": {
          "tex": "create:block/pipes",
          "uv": [
            8,
            0,
            4,
            2
          ]
        }
      }
    }
  ],
  "rim_connector/west": [
    {
      "from": [
        0,
        4,
        4
      ],
      "to": [
        4,
        12,
        12
      ],
      "faces": {
        "north": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            8,
            2
          ],
          "rot": 90
        },
        "south": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            2,
            8,
            0
          ],
          "rot": 90
        },
        "up": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            2,
            8,
            0
          ],
          "rot": 90
        },
        "down": {
          "tex": "create:block/pipes",
          "uv": [
            4,
            0,
            8,
            2
          ],
          "rot": 270
        }
      }
    }
  ]
};

type PipeDirName = 'down' | 'up' | 'north' | 'south' | 'west' | 'east';

const PIPE_DIRS: ReadonlyArray<{
  name: PipeDirName;
  delta: readonly [number, number, number];
  axis: 'x' | 'y' | 'z';
  opposite: PipeDirName;
}> = [
  { name: 'down', delta: [0, -1, 0], axis: 'y', opposite: 'up' },
  { name: 'up', delta: [0, 1, 0], axis: 'y', opposite: 'down' },
  { name: 'north', delta: [0, 0, -1], axis: 'z', opposite: 'south' },
  { name: 'south', delta: [0, 0, 1], axis: 'z', opposite: 'north' },
  { name: 'west', delta: [-1, 0, 0], axis: 'x', opposite: 'east' },
  { name: 'east', delta: [1, 0, 0], axis: 'x', opposite: 'west' },
];

export function isCreateFluidPipeBlock(id: string): boolean {
  return id === 'create:fluid_pipe' || id === 'create:encased_fluid_pipe';
}

export function straightPipeAxis(props?: Record<string, string>): 'x' | 'y' | 'z' | null {
  let found: 'x' | 'y' | 'z' | null = null;
  let connections = 0;
  for (const dir of PIPE_DIRS) {
    if (props?.[dir.name] !== 'true') continue;
    connections++;
    const other = PIPE_DIRS.find((d) => d.opposite === dir.name);
    if (other && props?.[other.name] === 'true') {
      if (found && found !== dir.axis) return null;
      found = dir.axis;
    }
  }
  return connections === 2 ? found : null;
}

export function shouldDrawPipeCasing(props?: Record<string, string>): boolean {
  for (const axis of ['x', 'y', 'z'] as const) {
    let n = 0;
    for (const dir of PIPE_DIRS) if (dir.axis !== axis && props?.[dir.name] === 'true') n++;
    if (n > 2) return true;
  }
  return false;
}

export function getCreateFluidPipeAttachments(
  id: string,
  props: Record<string, string> | undefined,
  neighbor: (dx: number, dy: number, dz: number) => BlockStateInfo | null,
): BakedElement[][] {
  const regular = id === 'create:fluid_pipe';
  const encased = id === 'create:encased_fluid_pipe';
  if ((!regular && !encased) || !props) return [];

  const out: BakedElement[][] = [];
  if (regular && shouldDrawPipeCasing(props)) {
    const casing = CREATE_FLUID_PIPE_PARTIALS['casing'];
    if (casing) out.push(casing);
  }

  const straightAxis = regular ? straightPipeAxis(props) : null;

  for (const dir of PIPE_DIRS) {
    if (props[dir.name] !== 'true') continue;
    const n = neighbor(dir.delta[0], dir.delta[1], dir.delta[2]);
    const nid = n?.id;
    const regularN = nid === 'create:fluid_pipe';
    const encasedN = nid === 'create:encased_fluid_pipe';
    const glassN = nid === 'create:glass_fluid_pipe';
    const unknownN = n === null;

    let attachment: 'NONE' | 'RIM' | 'DRAIN' = 'RIM';
    if (nid === 'create:mechanical_pump' && n?.props?.facing === dir.opposite) {
      attachment = 'NONE';
    } else if (encasedN && n?.props?.[dir.opposite] === 'true') {
      attachment = 'RIM';
    } else if (
      nid &&
      !regularN &&
      !encasedN &&
      !glassN &&
      nid !== 'create:hose_pulley' &&
      nid !== 'create:smart_fluid_pipe' &&
      nid !== 'create:fluid_valve' &&
      nid !== 'minecraft:air' &&
      nid !== 'minecraft:water' &&
      nid !== 'minecraft:lava' &&
      !nid.endsWith('_air')
    ) {
      attachment = 'DRAIN';
    }

    const rimConnector = CREATE_FLUID_PIPE_PARTIALS[`rim_connector/${dir.name}`];
    const rim = CREATE_FLUID_PIPE_PARTIALS[`rim/${dir.name}`];
    const drain = CREATE_FLUID_PIPE_PARTIALS[`drain/${dir.name}`];
    const connection = CREATE_FLUID_PIPE_PARTIALS[`connection/${dir.name}`];

    if (encased) {
      if (attachment === 'DRAIN') {
        if (rimConnector) out.push(rimConnector);
        if (drain) out.push(drain);
      }
      continue;
    }

    if (attachment === 'DRAIN') {
      if (rimConnector) out.push(rimConnector);
      if (drain) out.push(drain);
    } else if (attachment === 'NONE') {
      if (rimConnector) out.push(rimConnector);
    } else if (regularN || unknownN) {
      const arm = straightAxis === dir.axis ? connection : rimConnector;
      if (arm) out.push(arm);
    } else {
      if (rimConnector) out.push(rimConnector);
      if (rim) out.push(rim);
    }
  }

  return out;
}
