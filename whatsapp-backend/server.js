const express = require('express');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

// Increase EventEmitter max listeners to avoid warnings
EventEmitter.defaultMaxListeners = 20;

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "http://localhost:3000",
    methods: ["GET", "POST"]
  }
});

app.use(cors());
app.use(express.json());

// Stockage des sessions WhatsApp
const clients = new Map();

// Create a directory for session storage if it doesn't exist
const sessionDir = path.join(__dirname, '.wwebjs_auth');
if (!fs.existsSync(sessionDir)) {
  fs.mkdirSync(sessionDir, { recursive: true });
}

// Helper function to extract sessionId string from various input types
function getSessionId(input) {
  if (!input) return null;
  
  if (typeof input === 'string') {
    // Remove any "session-" prefix to avoid duplication
    return input.replace(/^session-+/, '');
  }
  
  if (typeof input === 'object' && input.id) {
    const id = String(input.id);
    return id.replace(/^session-+/, '');
  }
  
  return null;
}

// Function to create and configure a WhatsApp client
function createClient(sessionId) {
  // Ensure sessionId doesn't have "session-" prefix
  const cleanSessionId = getSessionId(sessionId);
  
  const client = new Client({
    authStrategy: new LocalAuth({ 
      clientId: cleanSessionId,
      dataPath: sessionDir  // Explicitly set the data path
    }),
    puppeteer: {
      headless: true,
      args: [
        '--no-sandbox', 
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage', // Add this to avoid resource issues
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--no-zygote',
        '--single-process', // Single process to reduce resource usage
        '--disable-gpu'
      ]
    },
    // Limit the number of concurrent browser instances
    maxRetries: 1,
    restartOnAuthFail: false
  });

  // Set up event listeners for the client
  client.on('qr', async (qr) => {
    console.log('QR Code généré pour:', cleanSessionId);
    const qrImage = await qrcode.toDataURL(qr);
    io.emit('qr', { sessionId: cleanSessionId, qrCode: qrImage });
  });

  client.on('ready', async () => {
    console.log('Client prêt:', cleanSessionId);
    const info = client.info;
    clients.set(cleanSessionId, client);
    
    io.emit('ready', {
      sessionId: cleanSessionId,
      phone: info.wid.user,
      name: info.pushname
    });

    loadChats(client, cleanSessionId);
  });

  client.on('authenticated', () => {
    console.log('Authentifié:', cleanSessionId);
    io.emit('authenticated', { sessionId: cleanSessionId });
  });

  client.on('auth_failure', () => {
    console.log('Échec authentification:', cleanSessionId);
    io.emit('auth_failure', { sessionId: cleanSessionId });
  });

  client.on('disconnected', (reason) => {
    console.log('Déconnecté:', cleanSessionId, reason);
    clients.delete(cleanSessionId);
    io.emit('disconnected', { sessionId: cleanSessionId, reason });
  });

  client.on('message', async (message) => {
    const chat = await message.getChat();
    io.emit('new-message', {
      sessionId: cleanSessionId,
      chatId: chat.id._serialized
    });
  });

  return client;
}

// Restore existing sessions on server start
function restoreExistingSessions() {
  if (!fs.existsSync(sessionDir)) {
    return;
  }

  const sessionFolders = fs.readdirSync(sessionDir);
  
  // Limit the number of sessions to restore to avoid resource exhaustion
  const maxSessionsToRestore = 5;
  const sessionsToRestore = sessionFolders.slice(0, maxSessionsToRestore);
  
  console.log(`Found ${sessionFolders.length} sessions, restoring ${sessionsToRestore.length} of them`);
  
  // Restore sessions with a delay between each to avoid resource issues
  sessionsToRestore.forEach((sessionId, index) => {
    const sessionPath = path.join(sessionDir, sessionId);
    if (fs.statSync(sessionPath).isDirectory()) {
      console.log(`Restoring session ${index + 1}/${sessionsToRestore.length}:`, sessionId);
      
      // Clean up the session ID by removing any "session-" prefixes
      const cleanSessionId = getSessionId(sessionId);
      
      // Delay initialization to avoid resource exhaustion
      setTimeout(() => {
        try {
          const client = createClient(cleanSessionId);
          
          client.on('ready', async () => {
            console.log('Client prêt (session restaurée):', cleanSessionId);
            const info = client.info;
            clients.set(cleanSessionId, client);
            
            // Notify all connected clients about the restored session
            io.emit('session-exists', {
              sessionId: cleanSessionId,
              phone: info.wid.user,
              name: info.pushname
            });
          });

          client.on('auth_failure', () => {
            console.log('Échec authentification (session restaurée):', cleanSessionId);
          });

          client.on('disconnected', (reason) => {
            console.log('Déconnecté (session restaurée):', cleanSessionId, reason);
            clients.delete(cleanSessionId);
          });

          client.initialize().catch(error => {
            console.error('Erreur initialisation session restaurée:', cleanSessionId, error.message);
          });
        } catch (error) {
          console.error('Error creating client for session:', cleanSessionId, error.message);
        }
      }, index * 2000); // 2 second delay between each session initialization
    }
  });
}

// Fonction pour charger les chats
async function loadChats(client, sessionId) {
  try {
    const chats = await client.getChats();
    const chatList = await Promise.all(
      chats.slice(0, 50).map(async (chat) => {
        const lastMessage = chat.lastMessage;
        return {
          id: chat.id._serialized,
          name: chat.name,
          isGroup: chat.isGroup,
          unreadCount: chat.unreadCount,
          lastMessage: lastMessage ? {
            body: lastMessage.body,
            timestamp: lastMessage.timestamp
          } : null,
          timestamp: chat.timestamp
        };
      })
    );

    io.emit('chats', { sessionId, chats: chatList });
  } catch (error) {
    console.error('Erreur chargement chats:', error);
  }
}

io.on('connection', (socket) => {
  console.log('Client connecté:', socket.id);

  // Check if a session already exists
  socket.on('check-session', async (sessionId) => {
    try {
      const formattedSessionId = getSessionId(sessionId);
      
      if (!formattedSessionId) {
        console.log('Invalid session ID received:', sessionId);
        socket.emit('session-not-found', { sessionId: sessionId });
        return;
      }
      
      const sessionPath = path.join(sessionDir, formattedSessionId);
      
      if (fs.existsSync(sessionPath)) {
        console.log('Session existante trouvée:', formattedSessionId);
        
        // Check if client is already initialized
        if (clients.has(formattedSessionId)) {
          const client = clients.get(formattedSessionId);
          const info = client.info;
          
          socket.emit('session-exists', {
            sessionId: formattedSessionId,
            phone: info.wid.user,
            name: info.pushname
          });
          
          loadChats(client, formattedSessionId);
        } else {
          // Create new client instance for existing session
          const client = createClient(formattedSessionId);
          await client.initialize();
        }
      } else {
        console.log('Aucune session existante pour:', formattedSessionId);
        socket.emit('session-not-found', { sessionId: formattedSessionId });
      }
    } catch (error) {
      console.error('Erreur vérification session:', error);
      socket.emit('error', { message: error.message });
    }
  });

  // Créer une nouvelle session WhatsApp
  socket.on('create-session', async (sessionId) => {
    try {
      const formattedSessionId = getSessionId(sessionId);
      
      if (!formattedSessionId) {
        socket.emit('error', { message: 'Invalid session ID' });
        return;
      }
      
      if (clients.has(formattedSessionId)) {
        socket.emit('session-exists', { message: 'Session déjà active' });
        return;
      }

      const client = createClient(formattedSessionId);
      await client.initialize();

    } catch (error) {
      console.error('Erreur création session:', error);
      socket.emit('error', { message: error.message });
    }
  });

  // Obtenir les chats d'une session
  socket.on('get-chats', async (sessionId) => {
    const formattedSessionId = getSessionId(sessionId);
    
    if (!formattedSessionId) {
      socket.emit('error', { message: 'Invalid session ID' });
      return;
    }
    
    const client = clients.get(formattedSessionId);
    if (client) {
      await loadChats(client, formattedSessionId);
    } else {
      console.log(`Client for session ${formattedSessionId} not ready yet. Asking frontend to retry.`);
      socket.emit('client-not-ready', { sessionId: formattedSessionId });
    }
  });

  // Obtenir les messages d'un chat
  socket.on('get-messages', async ({ sessionId, chatId }) => {
    try {
      const formattedSessionId = getSessionId(sessionId);
      
      if (!formattedSessionId) {
        socket.emit('error', { message: 'Invalid session ID' });
        return;
      }
      
      const client = clients.get(formattedSessionId);
      if (!client) {
        socket.emit('error', { message: 'Session non trouvée' });
        return;
      }

      const chat = await client.getChatById(chatId);
      const messages = await chat.fetchMessages({ limit: 50 });

      const messageList = messages.map(msg => ({
        id: msg.id._serialized,
        body: msg.body,
        timestamp: msg.timestamp,
        fromMe: msg.fromMe,
        author: msg.author || msg.from,
        type: msg.type,
        hasMedia: msg.hasMedia
      }));

      socket.emit('messages', {
        sessionId: formattedSessionId,
        chatId,
        messages: messageList
      });

    } catch (error) {
      console.error('Erreur chargement messages:', error);
      socket.emit('error', { message: error.message });
    }
  });

  // Envoyer un message
  socket.on('send-message', async ({ sessionId, chatId, message }) => {
    try {
      const formattedSessionId = getSessionId(sessionId);
      
      if (!formattedSessionId) {
        socket.emit('error', { message: 'Invalid session ID' });
        return;
      }
      
      const client = clients.get(formattedSessionId);
      if (client) {
        await client.sendMessage(chatId, message);
        console.log('✅ Message envoyé:', formattedSessionId, chatId);
        
        // Emit success event
        socket.emit('message-sent', { 
          sessionId: formattedSessionId, 
          chatId 
        });
      } else {
        socket.emit('error', { message: 'Session non trouvée' });
      }
    } catch (error) {
      console.error('Erreur envoi message:', error);
      socket.emit('error', { message: error.message });
    }
  });

  // Déconnecter une session
  socket.on('logout-session', async (sessionId) => {
    try {
      const formattedSessionId = getSessionId(sessionId);
      
      if (!formattedSessionId) {
        socket.emit('error', { message: 'Invalid session ID' });
        return;
      }
      
      const client = clients.get(formattedSessionId);
      if (client) {
        await client.logout();
        clients.delete(formattedSessionId);
        
        // Remove session directory
        const sessionPath = path.join(sessionDir, formattedSessionId);
        if (fs.existsSync(sessionPath)) {
          fs.rmSync(sessionPath, { recursive: true, force: true });
        }
        
        socket.emit('logged-out', { sessionId: formattedSessionId });
      }
    } catch (error) {
      socket.emit('error', { message: error.message });
    }
  });

  socket.on('disconnect', () => {
    console.log('Client déconnecté:', socket.id);
  });
});

// Restore existing sessions when server starts
restoreExistingSessions();

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`🚀 Serveur WhatsApp démarré sur le port ${PORT}`);
});