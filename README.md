\# NeuroScan AI



AI-assisted brain CT review prototype for detecting intracranial haemorrhage patterns and prioritising cases for clinician review.



\*\*Research prototype. Not a medical device. Not for diagnosis.\*\* All AI output is an estimate and must be reviewed by a qualified clinician.



\- Live site: https://neuroscan-app-flax.vercel.app/

\- Model files: https://huggingface.co/sukii-20/neuroscan-onnx

\- Author: Sukaina, BS Robotics \& AI, University of Lahore (Intro to AI project)



\## Problem

Emergency departments receive many head CT scans, and acute bleeding is time-critical. NeuroScan AI is a prototype that estimates haemorrhage probability per scan and helps organise cases for human review.



\## Features

\- Upload up to 10 CT slices (PNG or JPG) with a study code

\- Probabilities for 6 labels: any, epidural, intraparenchymal, intraventricular, subarachnoid, subdural

\- Exam-level result (maximum across slices) and a slice-disagreement uncertainty signal

\- Grad-CAM heatmap for the most suspicious slice (an explanation, not a lesion outline)

\- AI research priority (High / Medium / Low)

\- Login, case list with timers, viewer with reviewer notes and final review status

\- Responsive design for PC and mobile



\## Machine learning

\- \*\*Dataset:\*\* RSNA Intracranial Hemorrhage Detection (2019), radiologist-labelled head CT

\- \*\*Subset used:\*\* 8,000 slices (4,000 with haemorrhage, 4,000 without)

\- \*\*Split:\*\* 70% train, 15% validation, 15% test, grouped by patient to avoid leakage

\- \*\*Preprocessing:\*\* DICOM converted to 3 CT windows (brain, subdural, soft tissue) as 3 channels, resized to 224x224

\- \*\*Model:\*\* ResNet-50 pre-trained on ImageNet, fine-tuned (transfer learning) for multi-label classification (6 sigmoid outputs, binary cross-entropy)

\- \*\*Training:\*\* AdamW, 6 epochs, batch size 32, best checkpoint chosen by validation AUROC

\- \*\*Deployment:\*\* model exported to ONNX and run inside the browser with onnxruntime-web, so no separate server is needed



\### Test results (held-out test set)

label              AUROC  sens   spec   prec   F1

epidural           0.775  0.000  1.000  0.000  0.000

intraparenchymal   0.931  0.704  0.943  0.719  0.711

intraventricular   0.949  0.752  0.958  0.662  0.704

subarachnoid       0.855  0.503  0.915  0.503  0.503

subdural           0.882  0.601  0.940  0.727  0.658

any                0.934  0.905  0.784  0.791  0.844



\## Architecture

\- Frontend: HTML, CSS, JavaScript (onnxruntime-web for inference)

\- Backend: Node.js, Express, JWT authentication

\- Database: PostgreSQL (Neon)

\- Hosting: Vercel (site), Hugging Face (model files)



\## Run locally

1\. Install Node.js (LTS).

2\. Clone the repo, then create a `.env` file:

```

SESSION\_SECRET=any-long-random-text

DATABASE\_URL=

```



3\. Run:

```

npm install

npm start

```

4\. Open http://localhost:3000



\## Limitations

\- Balanced training subset, so real-world precision would be lower

\- One model, fixed 0.5 threshold, no calibration, no external validation

\- Weak on web images (domain shift) and on rare labels such as epidural

\- Grad-CAM is an explanation, not proof of where a bleed is

\- Retrospective public data does not establish clinical safety



\## Data and licence notes

RSNA data is for non-commercial research and education. It must not be redistributed, and no dataset images are included in this repository.

Dataset citation: Flanders AE, et al. The RSNA Brain CT Hemorrhage Dataset. Radiology: Artificial Intelligence. 2020;2(3). doi:10.1148/ryai.2020190211

