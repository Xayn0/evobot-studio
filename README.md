# EvoBot Studio — Neural Network & Robotics Physics Training Visualizer

Train real **multi-layer perceptron (MLP) neural networks** inside a deterministic **2D articulated rigid-body physics engine** — built to run 100% locally in your browser or Android phone, and crafted for **YouTube, Instagram Reels, and LinkedIn** AI/physics/robotics showcases.

> 🚀 **Zero API Keys Required:** All physics, forward neural propagation, neuroevolution (OpenAI-ES / Elitist GA / Adaptive Curriculum Hybrid), and video capture run 100% client-side.

---

## Key Features

- **3 Articulated Robotics Environments:**
  1. **Biped Walker** (`16` proprioceptive sensors → `4` hip/knee torque motors)
  2. **Quadruped Climber** (`24` sensors → `8` leg motors across flat, hills, hurdles, stairs, and curriculum terrains)
  3. **Cargo Carrier** (`28` sensors including live cargo stability & tilt → `8` leg motors balancing an independent rigid-body crate)
- **Live Neural Network Brain Visualizer:** Watch real-time node activations and synaptic weights firing step-by-step alongside ground reaction force arrows and champion center-of-mass trajectory ribbons.
- **Swarm Ghost Overlay & Time Machine Comparison:** Render 24+ parallel ghost agents learning simultaneously and compare **Gen 1 vs. Gen 50+** champions side-by-side.
- **Boston-Dynamics Poke Button:** Apply real physical impulse pushes mid-stride to watch learned balance reflexes recover.
- **Creator Recording Studio:** Built-in **16:9 YouTube**, **9:16 Reels/Shorts**, and **1:1 Square** framing modes with clean HUD toggle and native `MediaRecorder` WebM export.
- **Website/PWA + Android `.apk`:** Deployed automatically via GitHub Pages and compiled into a standalone Android `.apk` via GitHub Actions.
