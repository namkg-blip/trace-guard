/**
 * Fictional demo safety case for made-up vehicle features: a power seat, its backrest lock and a brake light.
 * Nothing here comes from a real vehicle, supplier or company. The ratings are invented for the demo.
 *
 * Deliberate gaps (five of the seventeen rules show up right away; the suspect rule appears after you edit a parent):
 *  - TSR-PS-3 has ASIL A under an ASIL C requirement with no decomposition, and no test
 *  - TSR-BR-1 / TSR-BR-2 split ASIL D into B(D) + A(D), which is not a valid pair
 *  - TST-BL-2 is a test with no parent
 *  - TST-BL-1 is still open
 */
export const DEMO_SPEC = {
  items: [
    // Power seat: a chain whose C -> B(C) + A(C) decomposition is consistent in notation and pairing
    // (seat ECU and a speed monitor in the body controller). Independence, for example of the speed
    // signal both paths use, is not assessed by Trace Guard.
    { ref: 'SG-PS', level: 'safety-goal', asil: 'C', summary: 'Power seat: avoid unintended seat movement while driving',
      description: 'Fictional demo item. The seat must not move unless the driver commands it.' },
    { ref: 'FSR-PS-1', level: 'fsr', asil: 'C', summary: 'Inhibit seat motor above a vehicle speed threshold',
      description: 'Seat adjustment shall be disabled while the vehicle moves faster than the configured threshold.' },
    { ref: 'TSR-PS-1', level: 'tsr', asil: 'B(C)', summary: 'Seat ECU cuts motor power when speed exceeds threshold',
      description: 'The seat ECU shall open the motor driver within 50 ms of a speed signal above the threshold.' },
    { ref: 'TSR-PS-2', level: 'tsr', asil: 'A(C)', summary: 'Body controller speed monitor opens the seat motor relay above threshold',
      description: 'A speed monitor in the body controller, independent of the seat ECU, shall open the seat motor supply relay while the vehicle speed is above the threshold.' },
    { ref: 'DES-PS-1', level: 'design', summary: 'Seat ECU motor driver enable logic', description: 'Design note for the motor driver enable path.' },
    { ref: 'DES-PS-2', level: 'design', summary: 'Body controller relay output for seat motor supply', description: 'Design note for the independent relay path.' },
    { ref: 'TST-PS-1', level: 'test', done: true, result: 'pass', summary: 'HIL test: motor cut-off at speed threshold', description: 'Verifies TSR for motor power cut-off timing.' },
    { ref: 'TST-PS-2', level: 'test', done: true, result: 'pass', summary: 'Bench test: relay opens above threshold with seat ECU disconnected', description: 'Verifies the independent path.' },

    // Power seat: a requirement whose ASIL is too low and which has no test
    { ref: 'FSR-PS-2', level: 'fsr', asil: 'C', summary: 'Check seat position commands for plausibility',
      description: 'Implausible position commands shall be rejected.' },
    { ref: 'TSR-PS-3', level: 'tsr', asil: 'A', summary: 'Reject position commands outside the mechanical range',
      description: 'The seat ECU shall ignore target positions outside the calibrated range.' },
    { ref: 'DES-PS-3', level: 'design', summary: 'Position command range check', description: 'Design note for the range check.' },

    // Backrest: invalid decomposition of ASIL D
    { ref: 'SG-BR', level: 'safety-goal', asil: 'D', summary: 'Backrest: avoid unintended backrest release',
      description: 'Fictional demo item. The backrest lock must stay engaged unless released by the occupant.' },
    { ref: 'FSR-BR-1', level: 'fsr', asil: 'D', summary: 'Keep backrest lock engaged without a valid release request',
      description: 'The lock actuator shall only release on a confirmed request.' },
    // Two redundant paths for the same requirement (each keeps the lock engaged on its own),
    // but rated B(D) + A(D), which is not a valid split of ASIL D.
    { ref: 'TSR-BR-1', level: 'tsr', asil: 'B(D)', summary: 'Seat controller keeps the latch engaged unless both release switch channels agree',
      description: 'The seat controller shall not drive the latch actuator open unless two independent release switch channels both report a release request.' },
    { ref: 'TSR-BR-2', level: 'tsr', asil: 'A(D)', summary: 'Independent latch monitor removes actuator power without a valid release request',
      description: 'A monitor in a separate controller shall cut the latch actuator supply if the latch starts to open while no valid release request is present.' },
    { ref: 'DES-BR-1', level: 'design', summary: 'Seat controller dual-channel release logic', description: 'Design note for the release logic.' },
    { ref: 'DES-BR-2', level: 'design', summary: 'Separate latch monitor with supply cut-off', description: 'Design note for the independent monitor.' },
    { ref: 'TST-BR-1', level: 'test', done: true, result: 'pass', summary: 'Test: one release channel alone does not open the latch', description: 'Verifies the dual-channel release logic.' },
    { ref: 'TST-BR-2', level: 'test', done: true, result: 'pass', summary: 'Test: monitor cuts supply on unrequested latch movement', description: 'Verifies the independent monitor.' },

    // Brake light: open test and an orphan test
    { ref: 'SG-BL', level: 'safety-goal', asil: 'B', summary: 'Brake light: avoid total loss of brake light indication when braking',
      description: 'Fictional demo item. Following traffic must still see that the vehicle is braking.' },
    { ref: 'FSR-BL-1', level: 'fsr', asil: 'B', summary: 'Light the fallback brake lamp segment on main lamp failure',
      description: 'A fallback lamp segment shall light while braking if the main brake lamp driver reports a fault.' },
    { ref: 'TSR-BL-1', level: 'tsr', asil: 'B', summary: 'Rear lamp controller enables the fallback segment on driver fault flag',
      description: 'The rear lamp controller shall enable the fallback segment within 100 ms of the fault flag while the brake pedal is pressed.' },
    { ref: 'DES-BL-1', level: 'design', summary: 'Fallback segment LED driver', description: 'Design note for the fallback segment.' },
    { ref: 'TST-BL-1', level: 'test', summary: 'Test: fallback segment lights on driver fault while braking', description: 'Verifies the fallback path. Not run yet.' },
    { ref: 'TST-BL-2', level: 'test', done: true, result: 'pass', summary: 'Endurance test: lamp on/off cycles', description: 'A test that is not traced to any requirement.' },
  ],
  links: [
    ['SG-PS', 'FSR-PS-1'], ['FSR-PS-1', 'TSR-PS-1'], ['FSR-PS-1', 'TSR-PS-2'],
    ['TSR-PS-1', 'DES-PS-1'], ['TSR-PS-1', 'TST-PS-1'], ['TSR-PS-2', 'DES-PS-2'], ['TSR-PS-2', 'TST-PS-2'],
    ['SG-PS', 'FSR-PS-2'], ['FSR-PS-2', 'TSR-PS-3'], ['TSR-PS-3', 'DES-PS-3'],
    ['SG-BR', 'FSR-BR-1'], ['FSR-BR-1', 'TSR-BR-1'], ['FSR-BR-1', 'TSR-BR-2'],
    ['TSR-BR-1', 'DES-BR-1'], ['TSR-BR-1', 'TST-BR-1'], ['TSR-BR-2', 'DES-BR-2'], ['TSR-BR-2', 'TST-BR-2'],
    ['SG-BL', 'FSR-BL-1'], ['FSR-BL-1', 'TSR-BL-1'], ['TSR-BL-1', 'DES-BL-1'], ['TSR-BL-1', 'TST-BL-1'],
  ],
};
