import React, { useState, useEffect, useRef } from 'react';
import { MessageCircle, Plus, QrCode, CheckCircle, Loader, Trash2, Send, X, AlertCircle } from 'lucide-react';

// Socket.IO client setup with better error handling
let socket = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 5;

const initializeSocket = (setConnectionError) => {
  if (socket && socket.connected) {
    return socket;
  }

  try {
    const io = require('socket.io-client');
    
    socket = io('http://localhost:5000', {
      transports: ['websocket', 'polling'],
      reconnectionDelay: 1000,
      reconnection: true,
      reconnectionAttempts: MAX_RECONNECT_ATTEMPTS,
      timeout: 10000,
    });

    socket.on('connect', () => {
      console.log('✅ Socket connected successfully');
      reconnectAttempts = 0;
      setConnectionError(null);
    });

    socket.on('connect_error', (error) => {
      reconnectAttempts++;
      console.error('❌ Socket connection error:', error.message);
      
      if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        setConnectionError('Impossible de se connecter au serveur. Vérifiez que le backend est démarré sur le port 5000.');
      } else {
        setConnectionError(`Tentative de connexion ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}...`);
      }
    });

    socket.on('disconnect', (reason) => {
      console.log('Socket disconnected:', reason);
    });

    return socket;
  } catch (error) {
    console.error('Failed to initialize socket:', error);
    setConnectionError('Erreur lors de l\'initialisation de la connexion. Vérifiez que socket.io-client est installé.');
    return null;
  }
};

const WhatsAppMultiAccount = () => {
  const [accounts, setAccounts] = useState([]);
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [qrCode, setQrCode] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('');
  const [connectionError, setConnectionError] = useState(null);
  const [chats, setChats] = useState([]);
  const [selectedChat, setSelectedChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageInput, setMessageInput] = useState('');
  const [isLoadingChats, setIsLoadingChats] = useState(false);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [isSendingMessage, setIsSendingMessage] = useState(false);
  const messagesEndRef = useRef(null);

  const selectedAccountRef = useRef(null);
  const selectedChatRef = useRef(null);
  const isLoadingChatsRef = useRef(false);
  const pendingSessionRef = useRef(null);

  useEffect(() => {
    selectedAccountRef.current = selectedAccount;
  }, [selectedAccount]);

  useEffect(() => {
    selectedChatRef.current = selectedChat;
  }, [selectedChat]);

  useEffect(() => {
    isLoadingChatsRef.current = isLoadingChats;
  }, [isLoadingChats]);

  // Initialize socket connection
  useEffect(() => {
    const currentSocket = initializeSocket(setConnectionError);
    
    if (!currentSocket) {
      return;
    }

    const handleQR = ({ sessionId, qrCode }) => {
      console.log('📱 QR Code received for:', sessionId);
      setQrCode(qrCode);
      setConnectionStatus('Scannez le QR code avec votre WhatsApp');
      // Store pending session
      pendingSessionRef.current = sessionId;
    };

    const handleAuthenticated = ({ sessionId }) => {
      console.log('🔐 Authenticated:', sessionId);
      setConnectionStatus('Authentification réussie, chargement...');
    };

    const handleSessionExists = ({ sessionId, phone, name }) => {
      console.log('✅ Session exists:', name);
      const account = { id: sessionId, name: name, phone: `+${phone}`, status: 'connected' };
      
      setAccounts(prev => {
        const filtered = prev.filter(acc => acc.id !== sessionId);
        return [...filtered, account];
      });
      
      if (!selectedAccountRef.current) {
        setSelectedAccount(account);
        setIsLoadingChats(true);
        currentSocket.emit('get-chats', sessionId);
      }
    };

    const handleReady = ({ sessionId, phone, name }) => {
      console.log('✅ Session ready:', name);
      const newAccount = { id: sessionId, name: name, phone: `+${phone}`, status: 'connected' };
      
      setAccounts(prev => {
        const filtered = prev.filter(acc => acc.id !== sessionId);
        const updated = [...filtered, newAccount];
        
        // Save to localStorage immediately
        const accountIds = updated.map(acc => acc.id);
        localStorage.setItem('whatsapp_accounts', JSON.stringify(accountIds));
        
        return updated;
      });
      
      setSelectedAccount(newAccount);
      setShowAddAccount(false);
      setQrCode(null);
      setConnectionStatus('');
      setIsReconnecting(false);
      pendingSessionRef.current = null;
      
      setIsLoadingChats(true);
      currentSocket.emit('get-chats', sessionId);
    };

    const handleChats = ({ sessionId, chats: chatList }) => {
      console.log(`📋 ${chatList.length} conversations received`);
      if (selectedAccountRef.current?.id === sessionId) {
        setChats(chatList);
        setIsLoadingChats(false);
      }
    };

    const handleClientNotReady = ({ sessionId }) => {
      if (selectedAccountRef.current?.id === sessionId && isLoadingChatsRef.current) {
        console.log("⏳ Backend not ready, retrying in 2 seconds...");
        setTimeout(() => {
          currentSocket.emit('get-chats', sessionId);
        }, 2000);
      }
    };

    const handleMessages = ({ sessionId, chatId, messages: messageList }) => {
      if (selectedAccountRef.current?.id === sessionId && selectedChatRef.current?.id === chatId) {
        setMessages(messageList);
        setIsLoadingMessages(false);
      }
    };

    const handleMessageSent = ({ sessionId, chatId }) => {
      console.log('✅ Message sent successfully');
      setIsSendingMessage(false);
      
      // Refresh messages for current chat
      if (selectedAccountRef.current?.id === sessionId && selectedChatRef.current?.id === chatId) {
        setTimeout(() => {
          currentSocket.emit('get-messages', { sessionId, chatId });
        }, 500);
      }
      
      // Refresh chats to update last message
      setTimeout(() => {
        currentSocket.emit('get-chats', sessionId);
      }, 500);
    };

    const handleNewMessage = ({ sessionId, chatId }) => {
      console.log('📩 New message received');
      
      // Refresh current chat messages if viewing that chat
      if (selectedAccountRef.current?.id === sessionId && selectedChatRef.current?.id === chatId) {
        currentSocket.emit('get-messages', { sessionId, chatId });
      }
      
      // Refresh chats list
      currentSocket.emit('get-chats', sessionId);
    };

    const handleDisconnected = ({ sessionId }) => {
      console.log('❌ Session disconnected:', sessionId);
      setAccounts(prev => {
        const filtered = prev.filter(acc => acc.id !== sessionId);
        
        // Update localStorage
        const accountIds = filtered.map(acc => acc.id);
        if (accountIds.length > 0) {
          localStorage.setItem('whatsapp_accounts', JSON.stringify(accountIds));
        } else {
          localStorage.removeItem('whatsapp_accounts');
        }
        
        return filtered;
      });
      
      if (selectedAccountRef.current?.id === sessionId) {
        setSelectedAccount(null);
        setChats([]);
        setMessages([]);
        setSelectedChat(null);
      }
    };

    const handleError = ({ message }) => {
      console.error('❌ Error:', message);
      setConnectionStatus(`Erreur: ${message}`);
      setIsReconnecting(false);
      setIsLoadingChats(false);
      setIsLoadingMessages(false);
      setIsSendingMessage(false);
    };

    const handleSessionNotFound = ({ sessionId }) => {
      console.log('⚠️ Session not found:', sessionId);
      setAccounts(prev => {
        const filtered = prev.filter(acc => acc.id !== sessionId);
        
        // Update localStorage
        const accountIds = filtered.map(acc => acc.id);
        if (accountIds.length > 0) {
          localStorage.setItem('whatsapp_accounts', JSON.stringify(accountIds));
        } else {
          localStorage.removeItem('whatsapp_accounts');
        }
        
        return filtered;
      });
    };

    currentSocket.on('qr', handleQR);
    currentSocket.on('authenticated', handleAuthenticated);
    currentSocket.on('session-exists', handleSessionExists);
    currentSocket.on('ready', handleReady);
    currentSocket.on('chats', handleChats);
    currentSocket.on('client-not-ready', handleClientNotReady);
    currentSocket.on('messages', handleMessages);
    currentSocket.on('message-sent', handleMessageSent);
    currentSocket.on('new-message', handleNewMessage);
    currentSocket.on('disconnected', handleDisconnected);
    currentSocket.on('error', handleError);
    currentSocket.on('session-not-found', handleSessionNotFound);

    return () => {
      if (currentSocket) {
        currentSocket.off('qr', handleQR);
        currentSocket.off('authenticated', handleAuthenticated);
        currentSocket.off('session-exists', handleSessionExists);
        currentSocket.off('ready', handleReady);
        currentSocket.off('chats', handleChats);
        currentSocket.off('client-not-ready', handleClientNotReady);
        currentSocket.off('messages', handleMessages);
        currentSocket.off('message-sent', handleMessageSent);
        currentSocket.off('new-message', handleNewMessage);
        currentSocket.off('disconnected', handleDisconnected);
        currentSocket.off('error', handleError);
        currentSocket.off('session-not-found', handleSessionNotFound);
      }
    };
  }, []);

  // Load saved accounts on mount
  useEffect(() => {
    if (!socket || !socket.connected) {
      console.log('⏳ Waiting for socket connection...');
      return;
    }

    const savedAccounts = localStorage.getItem('whatsapp_accounts');
    if (savedAccounts) {
      try {
        const parsedAccounts = JSON.parse(savedAccounts);
        
        if (parsedAccounts.length > 0) {
          setIsReconnecting(true);
          setAccounts([]);
          
          parsedAccounts.forEach(accountId => {
            const sessionId = typeof accountId === 'string' ? accountId : accountId.id;
            console.log('🔍 Checking session:', sessionId);
            socket.emit('check-session', sessionId);
          });

          setTimeout(() => {
            setIsReconnecting(false);
          }, 10000);
        }
      } catch (error) {
        console.error('Error loading saved accounts:', error);
        localStorage.removeItem('whatsapp_accounts');
      }
    }
  }, [socket?.connected]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const startAddAccount = () => {
    if (!socket || !socket.connected) {
      setConnectionError('Non connecté au serveur. Impossible de créer une session.');
      return;
    }

    const sessionId = `session-${Date.now()}`;
    setShowAddAccount(true);
    setQrCode(null);
    setConnectionStatus('Initialisation de la connexion...');
    console.log('🔄 Creating session:', sessionId);
    socket.emit('create-session', sessionId);
  };

  const deleteAccount = (accountId) => {
    if (window.confirm('Voulez-vous déconnecter ce compte WhatsApp?')) {
      socket.emit('logout-session', accountId);
    }
  };

  const selectAccount = (account) => {
    setSelectedAccount(account);
    setSelectedChat(null);
    setMessages([]);
    setChats([]);
    setIsLoadingChats(true);
    socket.emit('get-chats', account.id);
  };

  const selectChat = (chat) => {
    setSelectedChat(chat);
    setMessages([]);
    setIsLoadingMessages(true);
    socket.emit('get-messages', {
      sessionId: selectedAccount.id,
      chatId: chat.id
    });
  };

  const sendMessage = () => {
    if (messageInput.trim() && selectedChat && selectedAccount && !isSendingMessage) {
      setIsSendingMessage(true);
      socket.emit('send-message', {
        sessionId: selectedAccount.id,
        chatId: selectedChat.id,
        message: messageInput
      });
      setMessageInput('');
    }
  };
  
  const formatTime = (timestamp) => {
    if (!timestamp) return '';
    const date = new Date(timestamp * 1000);
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const isYesterday = date.toDateString() === yesterday.toDateString();
    
    if (isToday) {
      return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    } else if (isYesterday) {
      return 'Hier';
    } else {
      return date.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    }
  };

  const formatMessageTime = (timestamp) => {
    if (!timestamp) return '';
    const date = new Date(timestamp * 1000);
    return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <div className="flex h-screen bg-gray-50">
      {/* Connection Error Banner */}
      {connectionError && (
        <div className="fixed top-0 left-0 right-0 bg-red-600 text-white px-4 py-3 flex items-center justify-center gap-2 z-50">
          <AlertCircle size={20} />
          <span>{connectionError}</span>
          <button
            onClick={() => window.location.reload()}
            className="ml-4 bg-white text-red-600 px-3 py-1 rounded text-sm font-semibold"
          >
            Recharger
          </button>
        </div>
      )}

      {/* Sidebar */}
      <div className="w-80 bg-white border-r border-gray-200 flex flex-col">
        <div className="p-4 border-b border-gray-200">
          <h1 className="text-xl font-bold text-gray-800 flex items-center gap-2 mb-4">
            <MessageCircle className="text-green-600" />
            WhatsApp Multi-Account
          </h1>
          <button
            onClick={startAddAccount}
            disabled={showAddAccount || isReconnecting}
            className="w-full bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white px-4 py-2 rounded-lg flex items-center justify-center gap-2 transition"
          >
            <Plus size={20} />
            Ajouter un compte
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {isReconnecting && (
            <div className="p-8 text-center text-gray-500">
              <Loader className="animate-spin mx-auto mb-4" size={40} />
              <p>Reconnexion des comptes...</p>
            </div>
          )}
          {accounts.length === 0 && !isReconnecting ? (
            <div className="p-8 text-center text-gray-500">
              <QrCode size={48} className="mx-auto mb-4 text-gray-400" />
              <p className="font-medium">Aucun compte connecté</p>
              <p className="text-sm mt-2">Connectez votre premier compte WhatsApp</p>
            </div>
          ) : (
            accounts.map((account) => (
              <div
                key={account.id}
                onClick={() => selectAccount(account)}
                className={`p-4 border-b border-gray-100 cursor-pointer hover:bg-gray-50 transition ${
                  selectedAccount?.id === account.id ? 'bg-green-50 border-l-4 border-l-green-600' : ''
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 flex-1">
                    <div className="w-12 h-12 rounded-full bg-green-600 text-white flex items-center justify-center font-bold text-lg">
                      {account.name?.[0]?.toUpperCase() || 'W'}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="font-semibold text-gray-800 truncate">{account.name}</h3>
                        <CheckCircle size={16} className="text-green-600 flex-shrink-0" />
                      </div>
                      <p className="text-sm text-gray-600 truncate">{account.phone}</p>
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteAccount(account.id);
                    }}
                    className="p-2 hover:bg-red-100 rounded-full transition"
                    title="Déconnecter"
                  >
                    <Trash2 size={18} className="text-red-600" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main Area */}
      <div className="flex-1 flex">
        {showAddAccount ? (
          <div className="flex-1 flex items-center justify-center bg-gradient-to-br from-green-50 to-blue-50">
            <div className="bg-white rounded-2xl shadow-xl p-8 max-w-md w-full relative">
              <button
                onClick={() => {
                  setShowAddAccount(false);
                  setQrCode(null);
                  setConnectionStatus('');
                }}
                className="absolute top-4 right-4 p-2 hover:bg-gray-100 rounded-full"
              >
                <X size={20} />
              </button>

              <h2 className="text-2xl font-bold text-gray-800 mb-2 text-center">
                Connecter WhatsApp
              </h2>
              <p className="text-gray-600 text-center mb-6">
                Scannez le QR code avec votre application WhatsApp
              </p>
              
              {qrCode ? (
                <div className="mb-6">
                  <img 
                    src={qrCode} 
                    alt="QR Code WhatsApp" 
                    className="mx-auto border-4 border-gray-200 rounded-xl p-4 bg-white w-64 h-64"
                  />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center mb-6 h-64">
                  <Loader className="animate-spin text-green-600 mb-4" size={48} />
                  <p className="text-gray-600">Génération du QR code...</p>
                </div>
              )}

              {connectionStatus && (
                <div className="p-3 rounded-lg text-center mb-4 bg-blue-100 text-blue-800 text-sm">
                  {connectionStatus}
                </div>
              )}

              <div className="text-sm text-gray-600 space-y-2 bg-gray-50 p-4 rounded-lg">
                <p className="font-semibold text-gray-800 mb-2">Instructions:</p>
                <p><span className="font-bold">1.</span> Ouvrez WhatsApp sur votre téléphone</p>
                <p><span className="font-bold">2.</span> Allez dans Menu → Appareils connectés</p>
                <p><span className="font-bold">3.</span> Appuyez sur "Connecter un appareil"</p>
                <p><span className="font-bold">4.</span> Scannez ce QR code</p>
              </div>
            </div>
          </div>
        ) : selectedAccount ? (
          <>
            <div className="w-96 bg-white border-r border-gray-200 flex flex-col">
              <div className="bg-green-600 text-white p-4">
                <h2 className="font-bold text-lg">{selectedAccount.name}</h2>
                <p className="text-sm text-green-100">
                  {isLoadingChats ? 'Chargement...' : `${chats.length} conversation${chats.length > 1 ? 's' : ''}`}
                </p>
              </div>
              
              <div className="flex-1 overflow-y-auto">
                {isLoadingChats ? (
                  <div className="flex flex-col items-center justify-center h-full text-gray-500">
                    <Loader className="animate-spin mb-4" size={40} />
                    <p>Chargement de vos conversations...</p>
                  </div>
                ) : chats.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-gray-500 p-8">
                    <MessageCircle size={48} className="mb-4 text-gray-400" />
                    <p className="text-center">Aucune conversation</p>
                  </div>
                ) : (
                  chats.map((chat) => (
                    <div
                      key={chat.id}
                      onClick={() => selectChat(chat)}
                      className={`p-4 border-b border-gray-100 cursor-pointer hover:bg-gray-50 transition ${
                        selectedChat?.id === chat.id ? 'bg-green-50' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-12 h-12 rounded-full bg-gradient-to-br from-green-400 to-green-600 text-white flex items-center justify-center font-bold flex-shrink-0">
                          {chat.name?.[0]?.toUpperCase() || '?'}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex justify-between items-baseline mb-1">
                            <h3 className="font-semibold text-gray-800 truncate">
                              {chat.name || 'Sans nom'}
                              {chat.isGroup && <span className="text-xs text-gray-500 ml-1">(Groupe)</span>}
                            </h3>
                            <span className="text-xs text-gray-500 ml-2 flex-shrink-0">
                              {formatTime(chat.timestamp)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <p className="text-sm text-gray-600 truncate">
                              {chat.lastMessage?.body || 'Aucun message'}
                            </p>
                            {chat.unreadCount > 0 && (
                              <span className="bg-green-600 text-white text-xs rounded-full px-2 py-1 ml-2 flex-shrink-0">
                                {chat.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="flex-1 flex flex-col">
              {selectedChat ? (
                <>
                  <div className="bg-green-600 text-white p-4 flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-green-500 flex items-center justify-center font-bold">
                      {selectedChat.name?.[0]?.toUpperCase() || '?'}
                    </div>
                    <div>
                      <h2 className="font-bold">{selectedChat.name}</h2>
                      {selectedChat.isGroup && (
                        <p className="text-xs text-green-100">Groupe</p>
                      )}
                    </div>
                  </div>
                  
                  <div className="flex-1 overflow-y-auto p-4 bg-gray-100">
                    {isLoadingMessages ? (
                      <div className="flex flex-col items-center justify-center h-full text-gray-500">
                        <Loader className="animate-spin mb-4" size={40} />
                        <p>Chargement des messages...</p>
                      </div>
                    ) : messages.length === 0 ? (
                      <div className="flex flex-col items-center justify-center h-full text-gray-500">
                        <MessageCircle size={48} className="mb-4 text-gray-400" />
                        <p>Aucun message</p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {messages.map((msg, index) => (
                          <div
                            key={msg.id || index}
                            className={`flex ${msg.fromMe ? 'justify-end' : 'justify-start'}`}
                          >
                            <div
                              className={`max-w-md px-4 py-2 rounded-lg ${
                                msg.fromMe
                                  ? 'bg-green-500 text-white rounded-br-none'
                                  : 'bg-white text-gray-800 rounded-bl-none shadow-sm'
                              }`}
                            >
                              {!msg.fromMe && selectedChat.isGroup && (
                                <p className="text-xs font-semibold mb-1 text-green-600">
                                  {msg.author || 'Inconnu'}
                                </p>
                              )}
                              <p className="text-sm break-words whitespace-pre-wrap">
                                {msg.body || '(Message vide)'}
                              </p>
                              <p
                                className={`text-xs mt-1 ${
                                  msg.fromMe ? 'text-green-100' : 'text-gray-500'
                                }`}
                              >
                                {formatMessageTime(msg.timestamp)}
                              </p>
                            </div>
                          </div>
                        ))}
                        <div ref={messagesEndRef} />
                      </div>
                    )}
                  </div>
                  
                  <div className="bg-white p-4 border-t flex gap-2">
                    <input
                      type="text"
                      value={messageInput}
                      onChange={(e) => setMessageInput(e.target.value)}
                      onKeyPress={(e) => e.key === 'Enter' && !e.shiftKey && sendMessage()}
                      placeholder="Tapez votre message..."
                      disabled={isSendingMessage}
                      className="flex-1 border border-gray-300 rounded-full px-4 py-2 focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent disabled:bg-gray-100"
                    />
                    <button
                      onClick={sendMessage}
                      disabled={!messageInput.trim() || isSendingMessage}
                      className="bg-green-600 text-white p-3 rounded-full hover:bg-green-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition flex items-center justify-center"
                    >
                      {isSendingMessage ? (
                        <Loader className="animate-spin" size={20} />
                      ) : (
                        <Send size={20} />
                      )}
                    </button>
                  </div>
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center bg-gray-50">
                  <div className="text-center text-gray-500">
                    <MessageCircle size={64} className="mx-auto mb-4 text-gray-400" />
                    <p className="text-lg">Sélectionnez une conversation</p>
                    <p className="text-sm mt-2">Choisissez un contact pour voir les messages</p>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center bg-gray-50">
            <div className="text-center text-gray-500">
              <MessageCircle size={64} className="mx-auto mb-4 text-gray-400" />
              <p className="text-lg font-medium">Bienvenue sur WhatsApp Multi-Account</p>
              <p className="text-sm mt-2">Sélectionnez ou ajoutez un compte pour commencer</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default WhatsAppMultiAccount;