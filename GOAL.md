# Build Robots goals

## Current priority: clear component drawings and correct tour order

Fix the graphics so meshes and geometry read as clean line drawings wherever solid surfaces would hide useful details, especially servo internals and the EtherCAT drive. Show the surrounding robot, housings, and electrical cabinet as restrained context or cutaways, with readable component edges and silhouettes. Keep the full-screen light theme, large black text, grayscale geometry, red highlights, and clear previous/next arrows.

Present the robot subcomponents in this order, keeping each internal cutaway immediately after its overview:

1. Servo motor and its internal cutaway.
2. Harmonic gear reducer.
3. CNC-machined robot link.
4. EtherCAT drive mounted inside the electrical cabinet.
5. Camera and its internal cutaway.
6. Laser head mounted on the robot.
7. Fiber laser source and power supply.

## Site objective

Build a simple globe-to-component manufacturing tour in `buildrobots/v1`, retaining every geographic and equipment layer adapted from Deploy Robotic. Keep the plan and signup pages working, store website contacts and messages in Cloudflare D1, and deploy verified changes from GitHub `main` to `buildrobots.us`.
