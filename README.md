# Nexus Messenger · Real-Time Messaging Web Application

**Nexus Messenger** is a fully featured real-time chat application built as an in-depth exploration of modern full-stack development. It brings together seamless communication, intelligent assistance, and an elegant interface into one cohesive system. Designed with both scalability and user experience in mind, Nexus Messenger demonstrates how advanced backend architectures and refined frontend design can converge to deliver an experience that is reliable, responsive, and engaging.

At its core, Nexus Messenger is an **instant messaging platform** that allows users to connect instantly through direct and group conversations. Beyond simple text messaging, it supports a rich set of features expected in a modern communication tool: intelligent AI-powered message autocompletion, customizable profile and group pictures, file sharing, typing indicators, read receipts, and expressive communication through an integrated emoji picker. These features are delivered through a clean and modern glassmorphism-inspired user interface, designed to provide clarity and elegance while remaining highly functional.

From the perspective of software engineering, Nexus Messenger highlights the integration of **React and TypeScript** on the client, **Node.js and Redis** on the backend, **WebSockets** for real-time communication, and cloud-backed file storage through **Cloudflare R2**. It explores how systems like the **OpenAI API** can be integrated into user-facing applications in a practical and non-intrusive way, avoiding the common pitfall of overwhelming users with AI features. Combined with a containerized Docker development environment, comprehensive testing frameworks, and continuous integration pipelines, Nexus Messenger represents a complete demonstration of end-to-end system design.

<p align='center'><img src='https://github.com/Abhijeet-Pitumbur/Nexus-Messenger/blob/main/demo/screenshot-1.png'/></p>
<p align='center'><img src='https://github.com/Abhijeet-Pitumbur/Nexus-Messenger/blob/main/demo/screenshot-2.png'/></p>
<p align='center'><img src='https://github.com/Abhijeet-Pitumbur/Nexus-Messenger/blob/main/demo/screenshot-3.png'/></p>
<p align='center'><img src='https://github.com/Abhijeet-Pitumbur/Nexus-Messenger/blob/main/demo/screenshot-4.png'/></p>
<p align='center'><img src='https://github.com/Abhijeet-Pitumbur/Nexus-Messenger/blob/main/demo/demo-1.gif' width='92%'/></p>
<p align='center'><img src='https://github.com/Abhijeet-Pitumbur/Nexus-Messenger/blob/main/demo/demo-2.gif' width='92%'/></p>

## Key Features

### Direct and Group Messaging

- Engage in one-on-one direct messages (DMs) or participate in group chats.
- Group chats can be created with unique names and group pictures, offering personalization and structure.
- Messages are delivered instantly with WebSocket-powered real-time updates.

### Intelligent Messaging Assistance

- Integrated AI autocompletion provides smart, context-aware suggestions as users type.
- Suggestions are designed to enhance productivity and communication flow, offering relevant completions based on recent chat history.
- Autocompletions appear seamlessly in the text box and can be accepted effortlessly.

### Rich Media and File Support

- Users can upload and set their own profile pictures to personalize their identity.
- Groups can have distinct pictures, enabling quick visual identification.
- File attachments can be shared directly in conversations, appearing inline within the message stream for convenience.

### Real-Time Awareness

- Typing indicators notify users when others are composing messages, creating a more natural conversational flow.
- Read receipts confirm when messages have been seen, ensuring clarity of communication.
- Presence awareness keeps participants informed about who is online and active.

### Expressive Communication

- An integrated emoji picker allows users to enhance their conversations with a wide range of emojis.
- The picker is intuitive and searchable, making it easy to find and insert emojis in the flow of a conversation.

### User Experience and Design

- Nexus Messenger features a modern glassmorphism-inspired user interface, combining subtle transparency effects, stylish layered elements, and clean typography.
- The design emphasizes readability, visual appeal, and responsiveness across devices.
- Feedback mechanisms such as banners and overlays provide clear, non-intrusive communication about system events like errors or uploads.

## Technical Overview

### Frontend

- Developed with **React** and **TypeScript** for component-driven, type-safe interfaces.
- **WebSocket** integration enables instant updates for messages, typing events, and read receipts.
- Advanced UX components include AI autocompletion overlays, emoji picker integration, and responsive layouts.

### Backend

- Powered by **Node.js** with **TypeScript**, providing a clean and maintainable server codebase.
- **WebSockets** handle real-time communication for all chat-related events.
- **JWT-based authentication** secures WebSocket and HTTP endpoints.
- File attachments are managed through pre-signed upload and download URLs backed by **Cloudflare R2**.

### Data Layer

- **Redis** is used as the primary data store, optimized for fast access and real-time updates.
- Chat histories are stored as lists, presence is tracked with sorted sets, and unread counts are efficiently maintained.
- The system is designed with horizontal scalability in mind, supporting fan-out messaging and presence synchronization.

### Tooling and Infrastructure

- **Docker Compose** provides an isolated, reproducible development environment including Redis, client, and server services.
- **Testing** includes Jest for unit and integration tests, React Testing Library for UI components, and Supertest for HTTP endpoints.
- **CI/CD pipelines** are configured through GitLab CI to ensure automated builds, tests, and code quality checks.
- **Code quality** is enforced through ESLint and Prettier, with strict TypeScript configurations.

### AI Integration

- Autocompletion functionality is powered by the **OpenAI API**, integrated directly into the chat experience.
- The system leverages recent chat history to provide contextually relevant suggestions.

## Installation and Setup

### Clone the Repository

```bash
git clone https://github.com/Abhijeet-Pitumbur/Nexus-Messenger.git nexus
cd nexus
```

### Install Dependencies

```bash
npm install
```

### Option A: Run in Development Mode

Start the client, server, and Redis in development mode:

```bash
npm start
```

### Option B: Run the Entire Dockerized Stack

Alternatively, start the complete stack (client, server, Redis) using Docker:

```bash
npm run stack:start
```

### Launch Nexus Messenger

The Nexus Messenger web application would then available at http://localhost:5173

On the first startup, the Redis database is automatically seeded with sample users and conversations.  
You can log in using the following test credentials:

- **Alice** — `alice123`
- **Bob** — `bob123`
- **Cecilia** — `cecilia123`

Some features require external services:

- **File Uploads**: Configure Cloudflare R2 credentials in `server/.env`.
- **AI Message Autocompletion**: Configure an OpenAI API key in `server/.env`.

Use the provided `server/.env.example` file as a guide when setting up your environment variables.

## Technology Stack

- **Frontend**: React, TypeScript, CSS
- **Backend**: Node.js, WebSocket (WS), Redis
- **Authentication**: JSON Web Tokens (JWT)
- **Media Storage**: Cloudflare R2 (S3-compatible)
- **AI**: OpenAI API
- **DevOps**: Docker, GitLab CI/CD, Git
- **Testing**: Jest, React Testing Library, Supertest

## Purpose and Learning Outcomes

The goal of Nexus Messenger was to create a system that combines real-time communication, intelligent features, and modern user experience design. Through this project, the following objectives were achieved:

- Implementing low-latency **real-time communication systems** with WebSockets.
- Designing scalable data storage and presence models using **Redis**.
- Integrating **cloud storage** solutions for media and file sharing.
- Enhancing communication with **AI-powered features** integrated into the user experience.
- Establishing robust development workflows with **Docker, TypeScript, CI/CD pipelines, and comprehensive testing**.

Nexus Messenger serves as a demonstration of full-stack system design, blending reliability, scalability, and usability into a single cohesive project.

## Credits

Developed by **Abhijeet Pitumbur** as a comprehensive learning project in real-time systems, cloud integration, and modern full-stack engineering.
